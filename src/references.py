"""只读姿态库。按 URDF 关节名匹配数据，不打开参考场景、不占用它的编辑锁。"""
import hashlib
import re
import xml.etree.ElementTree as ET
from pathlib import Path

import scene_core as sc
import urdf_model


def _local(path, parent):
    return path.is_file() and path.resolve().parent == parent.resolve() and not path.is_symlink()


def _names(folder, rec):
    """只读取已经复制到场景内的 URDF，不解析外部网格路径。"""
    model_dir = folder / rec["dir"]
    path = model_dir / rec["urdf"]
    if not sc.inside(model_dir, folder / "模型") or not sc.inside(model_dir, folder) or not _local(path, model_dir):
        return []
    root = ET.parse(path).getroot()
    return [j.get("name") for j in root.findall("joint") if j.get("type") in urdf_model.MOVABLE]


def _versions(folder, rid, ds):
    for key, sub, label in [("mod", "修改", "已保存"), ("orig", "原始", "原始")]:
        parent, path = folder / sub / rid, folder / ds[key]
        if sc.inside(parent, folder) and _local(path, parent) and path.suffix.lower() == ".csv":
            yield label, path
    backups = folder / "_备份" / rid
    if not backups.is_dir() or not sc.inside(backups, folder):
        return
    prefix = Path(ds["mod"]).stem + "__"
    for path in sorted(backups.iterdir(), reverse=True):
        stamp = path.stem[len(prefix):]
        if (path.name.startswith(prefix) and path.suffix == ".csv" and _local(path, backups)
                and re.fullmatch(r"\d{8}_\d{6}_\d{6}", stamp)):
            yield "备份 " + stamp[:8] + " " + stamp[9:11] + ":" + stamp[11:13] + ":" + stamp[13:15], path


def _entries(scene, rid):
    if not scene.running:
        raise sc.SceneError("场景尚未运行")
    names = scene.models[scene.robot(rid)["model"]]["joint_names"]
    folders = [scene.folder]
    if scene.scenes_dir.is_dir():
        folders.extend(p for p in sorted(scene.scenes_dir.iterdir(), reverse=True)
                       if p.is_dir() and not p.is_symlink() and p.resolve() != scene.folder.resolve())
    for folder in folders:
        if not _local(folder / sc.SCENE_FILE, folder):
            continue
        try:
            data = sc.read_scene_json(folder)
            models = {mid: _names(folder, rec) for mid, rec in data["models"].items()}
            for robot in data["robots"]:
                other = models.get(robot["model"], [])
                if len(other) != len(names) or set(other) != set(names) or not re.fullmatch("[A-Z]+", robot["id"]):
                    continue
                for ds in robot["datasets"]:
                    versions = []
                    for label, path in _versions(folder, robot["id"], ds):
                        token = hashlib.sha256(str(path.resolve()).encode()).hexdigest()
                        versions.append((dict(id=token, label=label), path))
                    if versions:
                        info = dict(scene=folder.name, current=folder == scene.folder, rid=robot["id"],
                                    alias=robot.get("alias", ""), dataset=ds["id"], group=ds["group"], frames=ds["frames"],
                                    versions=[v for v, _ in versions])
                        yield info, versions, other
        except (sc.SceneError, ET.ParseError, KeyError, AttributeError, OSError, TypeError, ValueError):
            continue  # 其它场景损坏不应阻塞当前动作


def catalog(scene, rid):
    return dict(items=[info for info, _, _ in _entries(scene, rid)])


def load(scene, rid, token):
    # 不接受任意文件路径。取用时重新核对场景清单和文件归属，备份已轮换时提示刷新。
    for _, versions, names in _entries(scene, rid):
        for version, path in versions:
            if version["id"] == token:
                rows = sc.read_csv(path, 7 + len(names))
                return dict(names=names, frames=len(rows), values=[v for row in rows for v in row])
    raise sc.SceneError("该参考版本不可用，请刷新参考列表")
