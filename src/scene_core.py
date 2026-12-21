"""场景存储（与界面无关，只用标准库）。

场景文件夹 <场景目录>/YYYYMMDDNN/：
  scene.json            配置（模型、机器人、数据集、平滑默认值、镜头等），路径全部相对场景文件夹
  模型/<模型名>/        复制来的 URDF（网格路径改为相对）+ 网格
  原始/<机器人>/x.csv   导入时复制的副本，只读（0444），程序从不写
  修改/<机器人>/x.csv   保存的修改版，与导入文件同名
  _备份/<机器人>/       每次覆盖修改版前的旧文件（每个文件保留 KEEP_BACKUPS 份）
  _回收站/<时间>/        删除的数据集 / 机器人 / 模型
  修改记录.json / .md    保存记录
  草稿.json             未保存编辑的自动保存
  场景.lock             防止两个窗口同时打开
未点“运行”前，场景只在内存里，模型和 CSV 都从原位置只读。
"""
import datetime
import hashlib
import json
import math
import os
import re
import shutil
import socket
import stat
import sys
import tempfile
from pathlib import Path

import urdf_model

_KEEP_DRAFT = object()
FORMAT = 1
FPS = 50
KEEP_BACKUPS = 30
SCENE_FILE = "scene.json"
LOCK_FILE = "场景.lock"
DRAFT_FILE = "草稿.json"
LOG_JSON, LOG_MD = "修改记录.json", "修改记录.md"
ID_RE = re.compile(r"^\d{8}\d{2,3}$")


class SceneError(ValueError):
    pass


class Conflict(Exception):
    def __init__(self, files):
        super().__init__("这些文件在载入后被别的程序改过：" + "、".join(files))
        self.files = files


# ---------------------------------------------------------------- 小工具
def now_text():
    return f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S}"


def robot_name(i):
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def group_of(name):
    stem = re.sub(r" \(\d+\)$", "", Path(name).stem)
    return stem.rsplit("_", 1)[0] if "_" in stem else stem


def suffix_of(name):
    stem = re.sub(r" \(\d+\)$", "", Path(name).stem)
    return stem.rsplit("_", 1)[1] if "_" in stem else ""


def inside(path, folder):
    path, folder = os.path.realpath(path), os.path.realpath(folder)
    return os.path.commonpath([path, folder]) == folder


def csv_rows(path, nc=None):
    """预检和载入使用完全相同的数值规则。扫描时不在内存中积累整条动作。"""
    count = 0
    with open(path, encoding="utf-8-sig") as f:
        for ln, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                vals = [float(x) for x in line.split(",")]
            except ValueError:
                raise SceneError(f"{Path(path).name} 第 {ln} 行不是数字（CSV 应无表头）") from None
            if nc is None:
                nc = len(vals)
                if nc < 7:
                    raise SceneError(f"{Path(path).name} 至少需要 7 列位置与四元数数据，实际有 {nc} 列")
            if len(vals) != nc:
                raise SceneError(f"{Path(path).name} 第 {ln} 行有 {len(vals)} 列，该模型需要 {nc} 列（7 + {nc - 7} 个关节）")
            if not all(math.isfinite(v) for v in vals) or not any(vals[3:7]):
                raise SceneError(f"{Path(path).name} 第 {ln} 行存在无效数值或零四元数")
            count += 1
            yield vals
    if not count:
        raise SceneError(f"{Path(path).name} 是空文件")


def read_csv(path, nc):
    return list(csv_rows(path, nc))


def dataset_alias(robot, dataset):
    """复用同一机器人时，跟随动作组显示实际角色。手动改过的别名优先。"""
    return (dataset.get("role") if robot.get("auto_alias") else None) or robot["alias"]


def csv_shape(path):
    """快速检查：(帧数, 列数)；列数不一致时报错。"""
    n, cols = 0, None
    with open(path, encoding="utf-8") as f:
        for ln, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            c = line.count(",") + 1
            if cols is None:
                cols = c
            elif c != cols:
                raise SceneError(f"第 {ln} 行有 {c} 列，第一行有 {cols} 列")
            n += 1
    if not n:
        raise SceneError("空文件")
    return n, cols


def fmt_rows(rows):
    return "".join(",".join("%.6f" % v for v in r) + "\n" for r in rows)


def sha_file(path):
    return urdf_model.file_sha(path).hexdigest()


def mtime(path):
    return os.path.getmtime(path) if os.path.exists(path) else None


def atomic_write(path, text, mode=None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent, delete=False,
                                      prefix=".tmp_", suffix=path.suffix)
    try:
        with tmp:
            tmp.write(text)
        if mode is not None:
            os.chmod(tmp.name, mode)
        elif path.exists():
            shutil.copymode(path, tmp.name)
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def write_json(path, obj):
    atomic_write(path, json.dumps(obj, ensure_ascii=False, indent=1))


def copy_readonly(src, dst):
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    os.chmod(dst, stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH)


def next_scene_id(scenes_dir, when=None):
    day = f"{(when or datetime.date.today()):%Y%m%d}"
    used = set()
    if Path(scenes_dir).is_dir():
        for p in Path(scenes_dir).iterdir():
            if p.name.startswith(day) and p.name[8:].isdigit():
                used.add(int(p.name[8:]))
    k = 1
    while k in used:
        k += 1
    return day + (f"{k:02d}" if k < 100 else str(k))


def _pid_alive(pid):
    if pid == os.getpid():
        return True
    try:
        cmd = Path(f"/proc/{pid}/cmdline").read_bytes().decode("utf-8", "replace")
    except OSError:
        return False
    # 「场景编辑器」是早期版本的程序名，留着以便识别旧版本持有的锁
    return any(k in cmd for k in ("app_main", "数据集修改器", "dataset-editor", "场景编辑器", "scene_server"))


# ---------------------------------------------------------------- 场景
class Scene:
    """一个打开的场景。folder 为 None 表示尚未运行（只在内存中）。"""

    def __init__(self, scenes_dir, folder=None, data=None):
        self.scenes_dir = Path(scenes_dir)
        self.folder = Path(folder) if folder else None
        self.data = data or dict(format=FORMAT, id=None, name="", created=now_text(), updated=now_text(), fps=FPS,
                                 models={}, robots=[], next_robot=0, smooth=dict(pre=10, post=10), group=None, view=None)
        self.models = {}       # mid → 解析后的模型（含本机文件路径）
        self.locked = False
        self._mod_cache = {}
        if self.folder:
            self._check_paths()
            for mid, rec in self.data["models"].items():
                try:
                    self.models[mid] = urdf_model.parse(self.folder / rec["dir"] / rec["urdf"])
                except urdf_model.ModelError as e:
                    raise SceneError(f"模型 {mid} 无法载入：{e}") from None

    def _check_paths(self):
        """打开已有场景时确认 scene.json 里的路径都落在本场景的对应子目录内。"""
        def ok(rel, sub):
            return isinstance(rel, str) and inside(self.folder / rel, self.folder / sub)
        for mid, rec in self.data["models"].items():
            if not ok(rec.get("dir"), "模型") or not isinstance(rec.get("urdf"), str) or "/" in rec["urdf"]:
                raise SceneError(f"scene.json 中模型 {mid} 的路径无效")
        for r in self.data["robots"]:
            if r.get("model") not in self.data["models"]:
                raise SceneError(f"scene.json 中机器人 {r.get('id')} 引用了不存在的模型")
            for d in r.get("datasets", []):
                if not ok(d.get("orig"), f"原始/{r['id']}") or not ok(d.get("mod"), f"修改/{r['id']}"):
                    raise SceneError(f"scene.json 中 {r['id']}/{d.get('id')} 的路径无效")

    # ------------------------------------------------ 基本
    @property
    def running(self):
        return self.folder is not None

    def robot(self, rid):
        for r in self.data["robots"]:
            if r["id"] == rid:
                return r
        raise SceneError(f"没有机器人 {rid}")

    def dataset(self, rid, did):
        r = self.robot(rid)
        for d in r["datasets"]:
            if d["id"] == did:
                return r, d
        raise SceneError(f"机器人 {rid} 没有数据集 {did}")

    def path(self, rel):
        return self.folder / rel

    def source_of(self, d):
        """数据集的原始 CSV（运行后为场景内只读副本，运行前为导入源）。"""
        return self.path(d["orig"]) if self.running else Path(d["source"])

    def save_meta(self):
        if self.running:
            self.data["updated"] = now_text()
            write_json(self.path(SCENE_FILE), self.data)

    # ------------------------------------------------ 锁
    def acquire_lock(self):
        if not self.running:
            return
        lp = self.path(LOCK_FILE)
        if lp.exists():
            try:
                info = json.loads(lp.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                info = {}
            if info.get("host") == socket.gethostname() and info.get("pid") != os.getpid() and _pid_alive(info.get("pid", -1)):
                raise SceneError(f"场景 {self.data['id']} 已在另一个窗口中打开（进程 {info.get('pid')}）")
        write_json(lp, dict(pid=os.getpid(), host=socket.gethostname(), time=now_text()))
        self.locked = True

    def release_lock(self):
        if self.running and self.locked:
            lp = self.path(LOCK_FILE)
            try:
                if json.loads(lp.read_text(encoding="utf-8")).get("pid") == os.getpid():
                    lp.unlink()
            except (ValueError, OSError):
                pass
            self.locked = False

    # ------------------------------------------------ 模型
    def _unique_mid(self, base):
        base = re.sub(r"[\\/:*?\"<>|\s]+", "_", base).strip("._") or "model"
        mid, k = base, 2
        while mid in self.data["models"] or (self.running and self.path("模型") .joinpath(mid).exists()):
            mid, k = f"{base}_{k}", k + 1
        return mid

    def _copy_model(self, mid, model):
        dst = self.path("模型") / mid
        dst.mkdir(parents=True, exist_ok=False)
        for rel, src in model["meshes"].items():
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst / rel)
        name = Path(model["urdf"]).name
        atomic_write(dst / name, '<?xml version="1.0"?>\n' + urdf_model.rewrite_urdf(model["urdf"], model))
        return dict(dir=f"模型/{mid}", urdf=name)

    def add_model(self, urdf_path):
        """导入或复用模型，返回 mid。同内容（URDF + 网格）的模型只存一份。"""
        model = urdf_model.parse(urdf_path)
        sha = urdf_model.model_sha(model)
        for mid, rec in self.data["models"].items():
            if rec["sha256"] == sha:
                return mid
        mid = self._unique_mid(Path(urdf_path).resolve().parent.name)
        rec = dict(name=mid, robot=model["robot"], nc=model["nc"], sha256=sha, source=str(Path(urdf_path).resolve()),
                   dir=None, urdf=None, imported=now_text())
        if self.running:
            rec.update(self._copy_model(mid, model))
            model = urdf_model.parse(self.path(rec["dir"]) / rec["urdf"])
        self.data["models"][mid] = rec
        self.models[mid] = model
        self.save_meta()
        return mid

    def find_model(self, urdf_path):
        model = urdf_model.parse(urdf_path)
        sha = urdf_model.model_sha(model)
        same = next((mid for mid, rec in self.data["models"].items() if rec["sha256"] == sha), None)
        return model, same

    def delete_model(self, mid):
        if mid not in self.data["models"]:
            raise SceneError(f"没有模型 {mid}")
        users = [r["id"] for r in self.data["robots"] if r["model"] == mid]
        if users:
            raise SceneError(f"模型 {mid} 仍被机器人 {'、'.join(users)} 使用，请先删除这些机器人")
        rec = self.data["models"].pop(mid)
        self.models.pop(mid, None)
        moved = None
        if self.running and rec.get("dir"):
            moved = self._recycle([rec["dir"]], f"模型_{mid}")
        self.save_meta()
        return moved

    # ------------------------------------------------ 机器人 / 数据集
    def add_robot(self, mid, csvs, alias=None):
        if mid not in self.models:
            raise SceneError(f"没有模型 {mid}")
        if not csvs:
            raise SceneError("请至少选择一个数据集（CSV）")
        nc = self.models[mid]["nc"]
        checked = [self._check_csv(p, nc) for p in csvs]
        rid = robot_name(self.data["next_robot"])
        r = dict(id=rid, alias=alias or suffix_of(Path(csvs[0]).name) or self.models[mid]["robot"], model=mid,
                 datasets=[], active=None, created=now_text())
        self.data["next_robot"] += 1
        self.data["robots"].append(r)
        try:
            added = [self._add_dataset(r, p, sha, frames) for p, sha, frames in checked]
        except Exception:
            self.data["robots"].remove(r)
            raise
        r["active"] = added[0]["id"]
        self.save_meta()
        return r

    def add_datasets(self, rid, csvs):
        r = self.robot(rid)
        nc = self.models[r["model"]]["nc"]
        checked = [self._check_csv(p, nc) for p in csvs]
        known = {d["sha256"]: d["id"] for d in r["datasets"]}
        added, skipped = [], []
        for p, sha, frames in checked:
            if sha in known:
                skipped.append(f"{Path(p).name}（与已有的 {known[sha]} 内容相同）")
                continue
            d = self._add_dataset(r, p, sha, frames)
            known[sha] = d["id"]
            added.append(d)
        if r["active"] is None and added:
            r["active"] = added[0]["id"]
        self.save_meta()
        return added, skipped

    def _check_csv(self, p, nc):
        p = Path(p).resolve()
        if not p.is_file():
            raise SceneError(f"找不到文件 {p}")
        if p.suffix.lower() != ".csv":
            raise SceneError(f"{p.name} 不是 CSV 文件")
        frames = sum(1 for _ in csv_rows(p, nc))
        return p, sha_file(p), frames

    def _add_dataset(self, r, src, sha, frames):
        src = Path(src)
        names = {d["id"] for d in r["datasets"]}
        name, k = src.name, 2
        while name in names:
            name, k = f"{src.stem} ({k}){src.suffix}", k + 1
        orig_rel, mod_rel = f"原始/{r['id']}/{name}", f"修改/{r['id']}/{name}"
        if self.running:
            dst = self.path(orig_rel)
            if dst.exists():
                if sha_file(dst) != sha:
                    raise SceneError(f"场景里已有不同内容的 {orig_rel}")
            elif inside(src, self.folder) and src.resolve() == dst.resolve():
                pass
            else:
                copy_readonly(src, dst)
        d = dict(id=name, name=name, group=group_of(name), orig=orig_rel, mod=mod_rel, source=str(src), sha256=sha,
                 frames=frames, imported=now_text())
        r["datasets"].append(d)
        return d

    def delete_dataset(self, rid, did):
        r, d = self.dataset(rid, did)
        r["datasets"].remove(d)
        if r["active"] == did:
            r["active"] = r["datasets"][0]["id"] if r["datasets"] else None
        moved = self._recycle([d["orig"], d["mod"]], f"数据集_{rid}_{Path(did).stem}") if self.running else None
        self.save_meta()
        return moved

    def delete_robot(self, rid):
        r = self.robot(rid)
        self.data["robots"].remove(r)
        moved = self._recycle([f"原始/{rid}", f"修改/{rid}", f"_备份/{rid}"], f"机器人_{rid}") if self.running else None
        self.save_meta()
        return moved

    def update_robot(self, rid, alias=None, active=None):
        r = self.robot(rid)
        if alias is not None:
            alias = str(alias).strip()[:40]
            r["alias"] = alias or r["alias"]
            if alias:
                r["auto_alias"] = False
        if active is not None:
            if active and active not in {d["id"] for d in r["datasets"]}:
                raise SceneError(f"机器人 {rid} 没有数据集 {active}")
            r["active"] = active or None
        self.save_meta()
        return r

    def set_meta(self, **kw):
        for k in ("name", "group", "view", "smooth"):
            if k in kw and kw[k] is not None:
                v = kw[k]
                if k == "name":
                    v = str(v).strip()[:80]
                if k == "smooth":
                    v = dict(pre=max(0, min(500, int(v.get("pre", 10)))), post=max(0, min(500, int(v.get("post", 10)))))
                self.data[k] = v
        self.save_meta()

    # ------------------------------------------------ 回收站
    def _recycle(self, rels, label):
        stamp = f"{datetime.datetime.now():%Y%m%d_%H%M%S_%f}"
        bin_dir = self.path("_回收站") / f"{stamp}_{label}"
        moved = []
        for rel in rels:
            src = self.path(rel)
            if not src.exists():
                continue
            if not inside(src, self.folder):
                raise SceneError("拒绝移动场景外的文件")
            dst = bin_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
            moved.append(rel)
        return str(bin_dir.relative_to(self.folder)) if moved else None

    def recycle_size(self):
        if not self.running or not self.path("_回收站").exists():
            return 0
        return sum(p.stat().st_size for p in self.path("_回收站").rglob("*") if p.is_file())

    def empty_recycle(self):
        if self.running and self.path("_回收站").exists():
            shutil.rmtree(self.path("_回收站"))

    # ------------------------------------------------ 运行
    def run(self):
        if self.running:
            return
        if not self.data["robots"]:
            raise SceneError("请先导入至少一个机器人")
        self.scenes_dir.mkdir(parents=True, exist_ok=True)
        sid = next_scene_id(self.scenes_dir)
        folder = self.scenes_dir / sid
        folder.mkdir()
        try:
            self.folder = folder
            self.data["id"] = sid
            for mid, rec in self.data["models"].items():
                rec.update(self._copy_model(mid, self.models[mid]))
            for r in self.data["robots"]:
                for d in r["datasets"]:
                    src = Path(d["source"])
                    if sha_file(src) != d["sha256"]:
                        raise SceneError(f"{src} 在导入后被修改过，请删除该数据集后重新导入")
                    copy_readonly(src, self.path(d["orig"]))
            for mid, rec in self.data["models"].items():
                self.models[mid] = urdf_model.parse(self.path(rec["dir"]) / rec["urdf"])
            (folder / "修改").mkdir(exist_ok=True)
            self.save_meta()
            self.acquire_lock()
        except Exception:
            self.folder = None
            self.data["id"] = None
            for rec in self.data["models"].values():
                rec["dir"] = rec["urdf"] = None
            shutil.rmtree(folder, ignore_errors=True)
            raise

    # ------------------------------------------------ 数据读写
    def load_dataset(self, rid, did):
        r, d = self.dataset(rid, did)
        nc = self.models[r["model"]]["nc"]
        orig = read_csv(self.source_of(d), nc)
        res = dict(robot=rid, id=did, nc=nc, orig=[v for row in orig for v in row], frames=len(orig),
                   mod=None, mod_frames=None, mtime=None, warns=[], log=[])
        if self.running:
            pm = self.path(d["mod"])
            if pm.exists():
                mod = read_csv(pm, nc)
                res.update(mod=[v for row in mod for v in row], mod_frames=len(mod), mtime=mtime(pm))
                if len(mod) != len(orig):
                    res["warns"].append(f"修改版 {len(mod)} 帧 ≠ 原始 {len(orig)} 帧")
            res["log"] = self.read_log(rid, did)
        return res

    def is_modified(self, d):
        if not self.running:
            return False
        pm, po = self.path(d["mod"]), self.path(d["orig"])
        if not pm.exists() or not po.exists():
            return False
        sm, so = pm.stat(), po.stat()
        key = (sm.st_mtime_ns, sm.st_size, so.st_mtime_ns, so.st_size)
        hit = self._mod_cache.get(str(pm))
        if hit and hit[0] == key:
            return hit[1]
        res = sm.st_size != so.st_size or pm.read_bytes() != po.read_bytes()
        self._mod_cache[str(pm)] = (key, res)
        return res

    def save(self, items, force=False, log=None, draft=_KEEP_DRAFT):
        if not self.running:
            raise SceneError("场景还没有运行，不能保存")
        if not isinstance(items, list) or not items:
            raise SceneError("没有需要保存的数据")
        plan, conflicts, targets = [], [], {}
        mod_root, orig_root = self.path("修改"), self.path("原始")
        for it in items:
            r, d = self.dataset(it.get("robot"), it.get("dataset"))
            nc = self.models[r["model"]]["nc"]
            target = self.path(d["mod"])
            if not inside(target, mod_root) or inside(target, orig_root) or not inside(target, self.folder):
                raise SceneError("拒绝写入：目标不在本场景的 修改/ 文件夹内")
            key = f"{r['id']}/{d['id']}"
            if target.resolve() in targets:
                raise SceneError(f"重复的保存目标 {key}")
            targets[target.resolve()] = mtime(target)
            if not force and targets[target.resolve()] != it.get("mtime"):
                conflicts.append(key)
            expected = d["frames"]
            if target.exists():
                expected = csv_shape(target)[0]
            rows = it.get("rows")
            if not isinstance(rows, list) or len(rows) != expected:
                raise SceneError(f"{key}: 保存必须保留完整的 {expected} 帧")
            for i, x in enumerate(rows):
                if not isinstance(x, list) or len(x) != nc or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in x):
                    raise SceneError(f"{key} 第 {i} 帧应为 {nc} 个有限数值")
                qn = math.sqrt(sum(v * v for v in x[3:7]))
                if abs(qn - 1) > 1e-2:
                    raise SceneError(f"{key} 第 {i} 帧根四元数未归一化（|q|={qn:.4f}）")
            plan.append((r, d, target, rows, key))
        if conflicts:
            raise Conflict(conflicts)
        return self._save_batch(plan, log, draft, targets)

    def _save_batch(self, plan, log, draft, expected):
        """先写临时文件，准备好所有旧版副本才开始替换。发生 I/O 异常时按相反顺序恢复。"""
        tmp = Path(tempfile.mkdtemp(prefix=".保存中_", dir=self.folder))
        previous = tmp / "old"
        written, batch, committed, backups = {}, [], [], []
        retain = False
        try:
            previous.mkdir()
            for i, (r, d, target, rows, key) in enumerate(plan):
                target.parent.mkdir(parents=True, exist_ok=True)
                new = tmp / f"{i}.csv"
                atomic_write(new, fmt_rows(rows), mode=0o644)
                batch.append((new, target, None))
                written[key] = dict(file=d["mod"], backup=None)
            entry = dict(log or {}, time=now_text(), files=sorted(written))
            names = [LOG_JSON, LOG_MD, SCENE_FILE]
            if draft is not _KEEP_DRAFT:
                names.append(DRAFT_FILE)
            for name in names:
                old = self.path(name)
                if old.exists():
                    shutil.copy2(old, previous / name)
                    if name in (LOG_JSON, LOG_MD):
                        shutil.copy2(old, tmp / name)
            self._append_log(entry, tmp)
            damaged = LOG_JSON + ".损坏备份"
            if (tmp / damaged).exists():
                names.append(damaged)
                if self.path(damaged).exists():
                    shutil.copy2(self.path(damaged), previous / damaged)
            updated = now_text()
            write_json(tmp / SCENE_FILE, dict(self.data, updated=updated))
            if draft is not _KEEP_DRAFT and draft:
                write_json(tmp / DRAFT_FILE, dict(draft, time=updated))
            for name in names:
                old = previous / name
                new = None if name == DRAFT_FILE and not draft else tmp / name
                batch.append((new, self.path(name), old if old.exists() else None))
            for i, (r, d, target, _, key) in enumerate(plan):
                bk = self._backup(r["id"], target)
                if bk:
                    written[key]["backup"] = bk
                    backups.append(self.path(bk))
                    batch[i] = (batch[i][0], target, self.path(bk))
            for new, target, backup in batch:
                path = target.resolve()
                if path in expected and mtime(target) != expected[path]:
                    raise Conflict([target.name])
                if new is not None:
                    os.replace(new, target)
                else:  # 本次保存同时清空草稿
                    target.unlink(missing_ok=True)
                committed.append((target, backup))
            for _, _, target, _, key in plan:
                written[key]["mtime"] = mtime(target)
            self.data["updated"] = updated
        except Exception as exc:
            failures = []
            for target, backup in reversed(committed):
                try:
                    if backup is None:
                        target.unlink(missing_ok=True)
                    else:
                        os.replace(backup, target)
                except OSError as e:
                    failures.append(str(e))
            if failures:
                retain = True
                raise SceneError(f"保存回滚未完成，保留了 {tmp} 和 _备份/。{'、'.join(failures)}") from exc
            for backup in backups:
                backup.unlink(missing_ok=True)
            raise
        finally:
            if not retain:
                shutil.rmtree(tmp, ignore_errors=True)
        # 批量保存全部完成后才轮换备份。严格匹配时间后缀，避免清理掉同前缀的其它数据集。
        for r, _, target, _, _ in plan:
            folder = self.path("_备份") / r["id"]
            try:
                if folder.is_dir():
                    pattern = re.compile(re.escape(target.stem) + r"__\d{8}_\d{6}_\d{6}\.csv")
                    old = sorted(p for p in folder.iterdir() if pattern.fullmatch(p.name))
                    for path in old[:-KEEP_BACKUPS]:
                        path.unlink()
            except OSError as e:
                print(f"保留了额外备份，轮换失败：{e}", file=sys.stderr)
        return written, entry

    def _backup(self, rid, path):
        if not path.exists():
            return None
        d = self.path("_备份") / rid
        if not inside(d, self.folder):
            raise SceneError("备份路径不在当前场景内")
        d.mkdir(parents=True, exist_ok=True)
        dst = d / f"{path.stem}__{datetime.datetime.now():%Y%m%d_%H%M%S_%f}.csv"
        shutil.copy2(path, dst)
        return str(dst.relative_to(self.folder))

    def _append_log(self, entry, folder):
        jpath = folder / LOG_JSON
        log = []
        if jpath.exists():
            try:
                log = json.loads(jpath.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                shutil.copy2(jpath, str(jpath) + ".损坏备份")
        log.append(entry)
        write_json(jpath, log)
        mpath = folder / LOG_MD
        new = not mpath.exists()
        with open(mpath, "a", encoding="utf-8") as f:
            if new:
                f.write(f"# 修改记录（场景 {self.data['id']}）\n\n由数据集修改器保存时自动追加。角度单位 °，根位置单位 cm；"
                        "“实际改动帧”含平滑过渡帧。\n\n")
            f.write(f"## {entry['time']}\n\n")
            if entry.get("note"):
                f.write(f"备注：{entry['note']}\n\n")
            for it in entry.get("items", []):
                f.write(f"### {it.get('robot')}（{it.get('alias', '')}）· {it.get('dataset')}\n\n")
                for op in it.get("operations", []):
                    f.write(f"- {op['label']} · f{op['at']} · 影响 f{op['a']}–{op['b']}（{op['count']} 帧）\n")
                for k in it.get("keyframes", []):
                    sm = f"平滑 −{k.get('pre', 0)}/+{k.get('post', 0)}" if (k.get("pre") or k.get("post")) else "未平滑"
                    cols = "；".join(f"{c['name']} {c['from']} → {c['to']}" for c in k.get("cols", []))
                    f.write(f"- f{k.get('f')}（{sm}）：{cols}\n")
                segs = it.get("changed") or []
                if segs:
                    f.write("- 实际改动帧：" + "、".join(f"f{a}" + (f"–{b}" if b > a else "") for a, b in segs) + "\n")
                f.write("\n")

    def read_log(self, rid, did):
        jpath = self.path(LOG_JSON)
        if not jpath.exists():
            return []
        try:
            log = json.loads(jpath.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            return []
        out = []
        for e in log:
            items = [it for it in e.get("items", []) if it.get("robot") == rid and it.get("dataset") == did]
            if items:
                out.append(dict(e, items=items))
        return out

    # ------------------------------------------------ 草稿
    def read_draft(self):
        if not self.running or not self.path(DRAFT_FILE).exists():
            return None
        try:
            return json.loads(self.path(DRAFT_FILE).read_text(encoding="utf-8"))
        except (ValueError, OSError):
            return None

    def archive_draft(self):
        """部分恢复或跳过草稿时，为尚未套用的旧内容保留一份可追溯的副本。"""
        if not self.running:
            return None
        src = self.path(DRAFT_FILE)
        if not src.is_file():
            return None
        folder = self.path("_备份") / "草稿"
        if src.is_symlink() or not inside(folder, self.folder):
            raise SceneError("草稿备份路径异常")
        data = src.read_bytes()
        digest = hashlib.sha256(data).hexdigest()[:16]
        stamp = datetime.datetime.fromtimestamp(src.stat().st_mtime).strftime("%Y%m%d_%H%M%S")
        target = folder / f"草稿_{stamp}_{digest}.json"
        if not target.exists():
            folder.mkdir(parents=True, exist_ok=True)
            atomic_write(target, data.decode("utf-8"))
        return str(target.relative_to(self.folder))

    def write_draft(self, draft):
        if not self.running:
            return
        if not draft:
            self.path(DRAFT_FILE).unlink(missing_ok=True)
        else:
            write_json(self.path(DRAFT_FILE), dict(draft, time=now_text()))

    # ------------------------------------------------ 对外状态
    def mesh_file(self, mid, rel):
        model = self.models.get(mid)
        if model is None or rel not in model["meshes"]:
            raise SceneError("没有这个网格")
        return model["meshes"][rel]

    def public(self):
        robots = []
        for r in self.data["robots"]:
            robots.append(dict(id=r["id"], alias=r["alias"], auto_alias=bool(r.get("auto_alias")),
                               model=r["model"], active=r["active"],
                               datasets=[dict(id=d["id"], name=d["name"], group=d["group"], frames=d["frames"],
                                              role=d.get("role"), sha=d["sha256"],
                                              source=d["source"], modified=self.is_modified(d)) for d in r["datasets"]]))
        return dict(id=self.data["id"], name=self.data["name"], running=self.running, fps=self.data["fps"],
                    folder=str(self.folder) if self.folder else None, smooth=self.data["smooth"], group=self.data["group"],
                    view=self.data["view"], created=self.data["created"], updated=self.data["updated"],
                    models={mid: dict(name=rec["name"], robot=rec["robot"], nc=rec["nc"], source=rec["source"], sha=rec["sha256"][:16],
                                      users=[r["id"] for r in self.data["robots"] if r["model"] == mid])
                            for mid, rec in self.data["models"].items()},
                    robots=robots, next_robot=robot_name(self.data["next_robot"]), recycle_bytes=self.recycle_size(),
                    has_draft=self.path(DRAFT_FILE).exists() if self.running else False)


# ---------------------------------------------------------------- 场景目录
def inspect_csvs(paths, nc=None):
    """导入前预检：每个文件的帧数、列数、动作组，以及与模型列数是否相符。"""
    out = []
    for p in paths:
        p = Path(p)
        it = dict(path=str(p), name=p.name, group=group_of(p.name), suffix=suffix_of(p.name), ok=False)
        try:
            if p.suffix.lower() != ".csv":
                raise SceneError("不是 CSV 文件")
            if not p.is_file():
                raise SceneError("文件不存在")
            frames, cols = csv_shape(p)
            it.update(frames=frames, cols=cols)
            if nc is not None and cols != nc:
                raise SceneError(f"有 {cols} 列，该模型需要 {nc} 列")
            it["ok"] = True
        except (SceneError, OSError, UnicodeDecodeError) as e:
            it["error"] = str(e)
        out.append(it)
    return out


def expand_csv_paths(paths):
    """文件夹展开为其中的 *.csv（不递归，按名字排序）；其余原样保留，去重。"""
    out, seen = [], set()
    for p in paths or []:
        p = Path(str(p).strip()).expanduser()
        items = sorted(p.glob("*.csv"), key=lambda x: x.name) if p.is_dir() else [p]
        for x in items:
            if str(x) not in seen:
                seen.add(str(x))
                out.append(str(x))
    return out


def read_scene_json(folder):
    p = Path(folder) / SCENE_FILE
    if not p.is_file():
        raise SceneError(f"{folder} 不是场景文件夹（缺少 {SCENE_FILE}）")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (ValueError, OSError) as e:
        raise SceneError(f"{SCENE_FILE} 无法读取：{e}") from None
    if data.get("format") != FORMAT or not isinstance(data.get("robots"), list):
        raise SceneError(f"{SCENE_FILE} 格式不对或版本不支持")
    return data


def open_scene(scenes_dir, folder):
    folder = Path(folder).resolve()
    data = read_scene_json(folder)
    sc = Scene(scenes_dir, folder, data)
    sc.acquire_lock()
    return sc


def import_scene(scenes_dir, folder):
    """把外部场景文件夹复制进场景目录（换新编号），返回新文件夹。"""
    folder = Path(folder).resolve()
    data = read_scene_json(folder)
    scenes_dir = Path(scenes_dir)
    if inside(folder, scenes_dir) and folder.parent.resolve() == scenes_dir.resolve():
        raise SceneError("这个场景已经在场景目录里，直接打开即可")
    scenes_dir.mkdir(parents=True, exist_ok=True)
    sid = next_scene_id(scenes_dir)
    dst = scenes_dir / sid
    shutil.copytree(folder, dst, ignore=shutil.ignore_patterns(LOCK_FILE))
    data["imported_from"] = dict(path=str(folder), id=data.get("id"), time=now_text())
    data["id"] = sid
    write_json(dst / SCENE_FILE, data)
    return dst


def list_scenes(scenes_dir):
    out = []
    d = Path(scenes_dir)
    if not d.is_dir():
        return out
    for p in sorted(d.iterdir(), reverse=True):
        if not (p / SCENE_FILE).is_file():
            continue
        try:
            data = read_scene_json(p)
        except SceneError:
            continue
        out.append(dict(id=p.name, name=data.get("name", ""), updated=data.get("updated"), folder=str(p),
                        robots=[f"{r['id']}·{r.get('alias', '')}" for r in data["robots"]],
                        locked=(p / LOCK_FILE).exists()))
    return out
