"""将确认过的分配表作为一次导入提交。已有场景只允许追加，失败撤回本批文件。"""
import copy
import os
import tempfile
from pathlib import Path

import scene_core as sc
import urdf_model as um


def _model(stage, spec, resolved):
    if not isinstance(spec, dict):
        raise sc.SceneError("请先选择新机器人的模型")
    mid = spec.get("model")
    if mid:
        if mid not in stage.models:
            raise sc.SceneError(f"没有模型 {mid}")
        return mid
    src = spec.get("urdf")
    if not src or not isinstance(src, str):
        raise sc.SceneError("请先选择 URDF")
    if src not in resolved:
        resolved[src] = stage.add_model(src)
    mid = resolved[src]
    if spec.get("sha") != stage.data["models"][mid]["sha256"]:
        raise sc.SceneError(f"{src} 的模型或网格已变化，请重新选择")
    return mid


def _publish(scene, stage, additions):
    """先在同一个文件系统内完成复制与验证，再独占创建新路径，最后原子替换 scene.json。"""
    new_models = [mid for mid in stage.models if mid not in scene.models]
    with tempfile.TemporaryDirectory(prefix=".import_", dir=scene.folder) as temp:
        stage.folder = Path(temp)
        for mid in new_models:
            if scene.path("模型").joinpath(mid).exists():
                raise sc.SceneError(f"模型目录 {mid} 已存在，未覆盖")
            rec = stage.data["models"][mid]
            rec.update(stage._copy_model(mid, stage.models[mid]))
        for d in additions:
            if scene.path(d["mod"]).exists() or scene.path(d["mod"]).is_symlink():
                raise sc.SceneError(f"{d['mod']} 已存在，未覆盖")
            target = stage.path(d["orig"])
            sc.copy_readonly(d["source"], target)
            if sc.sha_file(target) != d["sha256"]:
                raise sc.SceneError(f"{d['name']} 在复制时发生变化，请重新扫描")

        created, dirs = [], []
        try:
            for p in sorted(stage.folder.rglob("*")):
                rel = p.relative_to(stage.folder)
                dst = scene.path(rel)
                if dst.is_symlink() or not sc.inside(dst, scene.folder):
                    raise sc.SceneError(f"场景内路径无效 {rel}")
                if p.is_dir():
                    if not dst.is_dir():
                        dst.mkdir()
                        dirs.append(dst)
                else:
                    try:
                        os.link(p, dst)
                    except FileExistsError:
                        raise sc.SceneError(f"{rel} 已存在，未覆盖") from None
                    created.append(dst)
            stage.folder = scene.folder
            for mid in new_models:
                rec = stage.data["models"][mid]
                stage.models[mid] = um.parse(stage.path(rec["dir"]) / rec["urdf"])
            stage.save_meta()
        except Exception:
            for file in reversed(created):
                file.unlink(missing_ok=True)
            for folder in reversed(dirs):
                try:
                    folder.rmdir()
                except OSError:
                    pass
            raise


def commit(scene, body):
    """rows 只包含用户勾选且待新增的文件。按角色、组和目标机器人三重检查冲突。"""
    rows = body.get("rows")
    if not isinstance(rows, list) or not rows or not all(isinstance(r, dict) for r in rows):
        raise sc.SceneError("请至少选择一个可导入的动作组")
    if body.get("folder") != (str(scene.folder) if scene.running else None):
        raise sc.SceneError("当前场景已切换，请重新打开批量导入")
    if body.get("next") != sc.robot_name(scene.data["next_robot"]):
        raise sc.SceneError("机器人列表已变化，请重新分配")

    # 此时 shadow 场景还没有 folder，所有修改都只发生在副本上。
    stage = sc.Scene(scene.scenes_dir, data=copy.deepcopy(scene.data))
    stage.models = dict(scene.models)
    existing = {r["id"]: r for r in stage.data["robots"]}
    known_roles = {(d["group"], d.get("role", sc.suffix_of(d["name"])))
                   for r in existing.values() for d in r["datasets"]}
    known_paths, additions, by_robot, resolved = set(), [], {}, {}
    for row in rows:
        rid = row.get("rid")
        if not isinstance(rid, str) or not rid:
            raise sc.SceneError("未指定机器人")
        by_robot.setdefault(rid, []).append(row)

    start = stage.data["next_robot"]
    new_ids = set(by_robot) - existing.keys()
    ordered = [sc.robot_name(start + i) for i in range(len(new_ids))]
    if set(ordered) != new_ids:
        raise sc.SceneError("新增机器人的编号不连续，请重新分配")
    specs = body.get("models") or {}
    for rid in [k for k in existing if k in by_robot] + ordered:
        r = existing.get(rid)
        if r is None:
            mid = _model(stage, specs.get(rid), resolved)
            r = dict(id=rid, model=mid, alias="", auto_alias=True, datasets=[], active=None, created=sc.now_text())
            stage.data["robots"].append(r)
            stage.data["next_robot"] += 1
        elif "auto_alias" not in r and r.get("alias") and any(
                sc.suffix_of(d["name"]) == r["alias"] for d in r["datasets"]):
            # 旧版用第一条 CSV 后缀做默认别名。旧动作保持原样，新动作跟随实际角色。
            r["auto_alias"] = True
        groups = {d["group"] for d in r["datasets"]}
        for row in by_robot[rid]:
            group, role = row.get("group"), row.get("role")
            if not isinstance(group, str) or not group.strip() or not isinstance(role, str):
                raise sc.SceneError("动作组名或角色无效")
            if group in groups:
                raise sc.SceneError(f"{group} 已有机器人 {rid} 的动作，未覆盖")
            if (group, role) in known_roles:
                raise sc.SceneError(f"{group} 中角色 {role or '单人'} 重复，请调整分组")
            path, sha, frames = stage._check_csv(row["path"], stage.models[r["model"]]["nc"])
            if sha != row.get("sha"):
                raise sc.SceneError(f"{path.name} 在预览后发生变化，请重新扫描")
            if path in known_paths:
                raise sc.SceneError(f"本批重复选择了 {path}")
            known_paths.add(path)
            groups.add(group)
            known_roles.add((group, role))
            d = stage._add_dataset(r, path, sha, frames)
            d.update(group=group, role=role)
            additions.append(d)
            if not r["active"]:
                r["active"] = d["id"]
        if rid in new_ids:
            roles = list(dict.fromkeys(d["role"] for d in r["datasets"] if d["role"]))
            r["alias"] = (roles[0] + (" 等" if len(roles) > 1 else "")) if roles else stage.models[r["model"]]["robot"]

    if scene.running:
        _publish(scene, stage, additions)
    elif body.get("run"):
        stage.run()
    scene.data, scene.models = stage.data, stage.models
    if not scene.running and stage.running:
        scene.folder, scene.locked = stage.folder, stage.locked
    return dict(added=len(additions), groups=len({d["group"] for d in additions}), created=ordered,
                used_urdfs=list(resolved))
