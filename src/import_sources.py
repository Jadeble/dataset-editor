"""本机的导入历史与只读扫描。历史独立于场景，不随场景复制或导出。"""
import json
import os
import threading
from pathlib import Path
from urllib.parse import unquote, urlsplit

import scene_core as sc
import urdf_model as um


def local_path(raw):
    """接受文件选择器、终端复制的带引号路径以及文件管理器复制的 file: URI。"""
    value = str(raw).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    if value.startswith("file:"):
        url = urlsplit(value)
        if url.netloc not in ("", "localhost"):
            raise sc.SceneError("只能选择本机文件")
        value = unquote(url.path)
    if not value or "\x00" in value:
        raise sc.SceneError("路径为空或无效")
    return Path(value).expanduser().resolve()


def _existing(items, directory=False):
    seen = set()
    for item in items:
        if not isinstance(item, str) or not item or item in seen:
            continue
        seen.add(item)
        try:
            p = Path(item)
            if p.is_absolute() and (p.is_dir() if directory else p.is_file()):
                yield p
        except (OSError, ValueError):
            continue


def model_option(path, label):
    model = um.parse(path)
    return dict(urdf=model["urdf"], robot=model["robot"], nc=model["nc"], sha=um.model_sha(model),
                label=label, warnings=model["warnings"])


class History:
    """文件对话框共用一份按用途分开的 MRU。选中才记，取消、目录消失或配置损坏都可继续。"""

    def __init__(self, scenes_dir, config_dir=None):
        conf = config_dir or os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
        self.file = Path(conf) / "dataset-editor" / "import.json"
        self.scenes = Path(scenes_dir)
        self.lock = threading.Lock()
        self.data = {}
        try:
            old = json.loads(self.file.read_text(encoding="utf-8"))
            for key in ("data", "urdf", "scene_dir"):
                if isinstance(old.get(key), list):
                    self.data[key] = [x for x in old[key] if isinstance(x, str)][:12]
        except (OSError, ValueError, AttributeError):
            pass

    def remember(self, kind, paths):
        if not paths:
            return
        key = kind if kind in ("urdf", "scene_dir") else "data"
        items = []
        for raw in paths:
            try:
                p = local_path(raw)
                if key == "urdf" and p.is_file():
                    items.append(str(p))
                elif p.is_dir():
                    items.append(str(p.parent if kind == "scene_dir" else p))
                elif key == "data" and p.is_file():
                    items.append(str(p.parent))
            except (OSError, ValueError, RuntimeError):
                continue
        if not items:
            return
        with self.lock:
            updated = list(dict.fromkeys(items + self.data.get(key, [])))[:12]
            if self.data.get(key) == updated:
                return
            self.data[key] = updated
            try:
                sc.write_json(self.file, self.data)
            except OSError:
                pass  # 只读主目录仍保留本次启动的选择

    def _scene_history(self):
        """仅从场景目录中的元数据推断初次使用的候选，无需开场景或拿锁。"""
        if not self.scenes.is_dir():
            return
        for folder in sorted(self.scenes.iterdir(), reverse=True):
            if folder.is_symlink() or not (folder / sc.SCENE_FILE).is_file():
                continue
            try:
                meta = sc.read_scene_json(folder)
                csvs = [d for r in meta["robots"] for d in r["datasets"]]
                csvs.sort(key=lambda d: d.get("imported", ""), reverse=True)
                dirs = list(dict.fromkeys(str(Path(d["source"]).parent) for d in csvs if d.get("source")))
                models = []
                for m in reversed(list(meta["models"].values())):
                    local = folder / m["dir"] / m["urdf"]
                    if sc.inside(local, folder / "模型") and sc.inside(local, folder) and local.is_file():
                        models.append((str(local), m.get("source"), m["sha256"], folder.name))
                yield dirs, models
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                continue

    def start(self, kind):
        key = kind if kind in ("urdf", "scene_dir") else "data"
        saved = self.data.get(key, [])
        if key == "scene_dir":
            return str(next(_existing(saved, True), self.scenes if self.scenes.is_dir() else Path.home()))
        if key == "urdf":
            for path in saved:
                parent = Path(path).parent
                if parent.is_absolute() and parent.is_dir():
                    return str(parent)
        else:
            for folder in _existing(saved, True):
                return str(folder)
        for dirs, models in self._scene_history():
            if key == "urdf":
                for local, source, *_ in models:
                    for file in _existing([source, local]):
                        return str(file.parent)
            else:
                for folder in _existing(dirs, True):
                    return str(folder)
        return str(Path.home())

    def catalog(self):
        folders = list(_existing(self.data.get("data", []), True))
        recent = [(p, "上次选择") for p in _existing(self.data.get("urdf", []))]
        known = set()
        parents = set()
        for dirs, models in self._scene_history():
            valid = list(_existing(dirs, True))
            # 多个子目录曾共同导入时，提供父目录快捷入口，不自动去扫描它。
            for path in valid:
                parent = path.parent
                if (parent not in (Path.home(), Path.home() / "Downloads", Path("/"))
                        and sum(x.parent == parent for x in valid) > 1):
                    parents.add(parent)
                    folders.append(parent)
                folders.append(path)
            for local, _, sha, label in models:
                if sha not in known:
                    recent.append((Path(local), "场景 " + label))
                    known.add(sha)
        choices, seen = [], set()
        for path, label in recent:
            try:
                choice = model_option(path, label)
                if choice["sha"] not in seen:
                    seen.add(choice["sha"])
                    choices.append(choice)
            except (OSError, ValueError, RuntimeError, um.ModelError):
                continue
        return dict(dirs=[dict(path=str(p), combined=p in parents)
                          for p in list(dict.fromkeys(folders))[:12]], models=choices)


def scan(paths, recursive=True):
    """扫描所选来源。对每条 CSV 完整数值预检，一条出错不影响其余条目。"""
    if not isinstance(paths, list) or not paths:
        raise sc.SceneError("请选择数据文件夹或 CSV")
    found, problems, markers, models = {}, [], [], []
    roots, walked, selected = [], set(), set()

    def problem(path, msg):
        problems.append(dict(path=str(path), error=str(msg)))

    def visit(p, explicit=False):
        if p in found:
            return
        kind = p.suffix.lower()
        if kind not in (".csv", ".urdf") and not (explicit and kind == ".xml"):
            if kind == ".txt" and p.stem.startswith("_缺_"):
                markers.append(p.stem[3:])
            elif explicit:
                problem(p, "请选择文件夹、CSV 或 URDF")
            return
        found[p] = kind

    for raw in paths:
        try:
            root = local_path(raw)
            if root in selected:
                continue
            selected.add(root)
            if root.is_file():
                roots.append(root)
                visit(root, True)
            elif root.is_dir():
                roots.append(root)
                for base, subdirs, names in os.walk(root, onerror=lambda e: problem(e.filename, e)):
                    folder = Path(base)
                    if folder in walked:
                        subdirs.clear()
                        continue
                    walked.add(folder)
                    if sc.SCENE_FILE in names:
                        problem(folder, "这是编辑器场景。请直接打开，或仅选择其中的原始数据目录")
                        subdirs.clear()
                        continue
                    subdirs[:] = sorted(d for d in subdirs if recursive and not d.startswith(".")
                                        and d not in ("_回收站", "_备份", "__MACOSX"))
                    for name in sorted(names):
                        p = folder / name
                        if not name.startswith(".") and not p.is_symlink() and p.is_file():
                            visit(p)
            else:
                problem(raw, "路径不存在或不是普通文件")
        except (OSError, ValueError, RuntimeError) as e:
            problem(raw, e)

    # 只点了部分 CSV 时，列出同目录候选的名字。预览中选择「补选同组」后才读取其内容。
    siblings = []
    for parent in sorted({p.parent for p in roots if p.suffix.lower() == ".csv"} - walked):
        try:
            for p in sorted(parent.iterdir()):
                if p in found or p.name.startswith(".") or p.is_symlink() or not p.is_file():
                    continue
                if p.suffix.lower() == ".csv":
                    siblings.append(dict(path=str(p), name=p.name, folder=str(parent)))
                elif p.suffix.lower() == ".txt" and p.stem.startswith("_缺_"):
                    markers.append(p.stem[3:])
        except OSError:
            continue
    files = []
    for path, kind in found.items():
        try:
            if kind == ".csv":
                before = path.stat()
                frames, cols = 0, 0
                for row in sc.csv_rows(path):
                    frames += 1
                    cols = len(row)
                sha = sc.sha_file(path)
                after = path.stat()
                if (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size):
                    raise sc.SceneError("扫描期间文件内容发生变化，请重新扫描")
                files.append(dict(path=str(path), name=path.name, folder=str(path.parent),
                                  frames=frames, cols=cols, sha=sha))
            else:
                models.append(model_option(path, "所选来源"))
        except (OSError, ValueError, RuntimeError, um.ModelError) as e:
            problem(path, e)
    return dict(files=files, problems=problems, markers=markers, siblings=siblings, models=models, roots=[str(p) for p in roots],
                dirs=[str(p) for p in roots if p.is_dir()])
