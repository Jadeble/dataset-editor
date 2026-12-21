"""数据集修改器的本地 HTTP 服务（只用标准库）。

只监听 127.0.0.1；/api/* 需要带启动时生成的随机 token（请求头 X-Token 或查询参数 t），并检查 Host，
这样本机其它网页无法调用。Qt 外壳和 dev 浏览器模式共用这一个服务。
"""
import json
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import batch_import
import import_sources
import references
import scene_core as sc
import scene_export
import urdf_model as um

CTYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
          ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml"}


def clean_env():
    """给外部程序（zenity、浏览器）用的环境变量。打包后 PyInstaller 把 LD_LIBRARY_PATH 指向 _internal/，
    外部程序继承它会加载到我们自带的库而崩溃，所以还原成启动前的值。只改副本，不动本进程（QtWebEngine 子进程要用）。"""
    env = dict(os.environ)
    if getattr(sys, "frozen", False):
        orig = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if orig:
            env["LD_LIBRARY_PATH"] = orig
        else:
            env.pop("LD_LIBRARY_PATH", None)
    return env


def open_external(target):
    """用系统默认程序打开网址 / 文件 / 文件夹，不等它结束。"""
    opener = shutil.which("xdg-open")
    if not opener:
        import webbrowser
        return webbrowser.open(target)
    subprocess.Popen([opener, target], env=clean_env(), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)
    return True


class NoDialog(Exception):
    pass


class Service:
    """把 HTTP 请求转成场景操作。所有场景操作串行执行（self.lock）。"""

    def __init__(self, scenes_dir, web_dir, vendor_dir, mode="browser", dialog=None, on_quit=None, version="",
                 config_dir=None):
        self.scenes_dir = Path(scenes_dir)
        self.web_dir, self.vendor_dir = Path(web_dir), Path(vendor_dir)
        self.mode, self.dialog, self.on_quit, self.version = mode, dialog, on_quit, version
        self.token = secrets.token_urlsafe(24)
        self.lock = threading.RLock()
        self.scene = sc.Scene(self.scenes_dir)
        self.history = import_sources.History(self.scenes_dir, config_dir)
        self.port = None
        self.last_seen = time.monotonic()

    # ------------------------------------------------ 状态
    def state(self):
        return dict(scene=self.scene.public(), scenes_dir=str(self.scenes_dir), mode=self.mode, version=self.version)

    def replace_scene(self, new):
        self.scene.release_lock()
        self.scene = new

    def shutdown(self):
        with self.lock:
            self.scene.release_lock()

    # ------------------------------------------------ 路由
    def get(self, path, q):
        one = lambda k: (q.get(k) or [""])[0]  # noqa: E731
        if path == "/api/ping":
            return dict(ok=True)
        if path == "/api/state":
            return self.state()
        if path == "/api/scenes":
            return dict(scenes=sc.list_scenes(self.scenes_dir), scenes_dir=str(self.scenes_dir))
        if path == "/api/import/sources":
            return self.history.catalog()
        if path == "/api/references":
            return references.catalog(self.scene, one("robot"))
        if path == "/api/reference":
            return references.load(self.scene, one("robot"), one("version"))
        if path == "/api/dataset":
            return self.scene.load_dataset(one("robot"), one("id"))
        if path == "/api/draft":
            return dict(draft=self.scene.read_draft())
        if path.startswith("/api/model/"):
            mid = path[len("/api/model/"):]
            if mid not in self.scene.models:
                raise sc.SceneError(f"没有模型 {mid}")
            return um.public(self.scene.models[mid])
        raise KeyError(path)

    def post(self, path, b):
        s = self.scene
        if path == "/api/scene/new" or path == "/api/scene/close":
            self.replace_scene(sc.Scene(self.scenes_dir))
        elif path == "/api/scene/open":
            folder = Path(b["folder"])
            if not folder.is_absolute():
                folder = self.scenes_dir / folder
            if s.running and folder.resolve() == s.folder.resolve():
                return self.state()
            new = sc.open_scene(self.scenes_dir, folder)
            self.replace_scene(new)
        elif path == "/api/scene/import":
            dst = sc.import_scene(self.scenes_dir, b["folder"])
            self.replace_scene(sc.open_scene(self.scenes_dir, dst))
        elif path == "/api/scene/meta":
            s.set_meta(**{k: b.get(k) for k in ("name", "group", "view", "smooth")})
            return dict(ok=True)
        elif path == "/api/model/inspect":
            model, same = s.find_model(b["urdf"])
            self.history.remember("urdf", [model["urdf"]])
            return dict(summary=um.summary(model), same=same, urdf=model["urdf"])
        elif path == "/api/import/scan":
            result = import_sources.scan(b.get("paths"), b.get("recursive", True))
            # 一次预览可能已累积多次选择，记住最近添加的目录。
            added = b.get("added", result["roots"])
            added_paths = set()
            for path in added:
                try:
                    added_paths.add(str(import_sources.local_path(path)))
                except (OSError, ValueError, RuntimeError):
                    continue
            self.history.remember("data", [p for p in result["roots"] if p in added_paths and
                                           (p in result["dirs"] or p.lower().endswith(".csv"))])
            return result
        elif path == "/api/import/apply":
            result = batch_import.commit(s, b)
            self.history.remember("urdf", result.pop("used_urdfs"))
            return self.state() | result
        elif path == "/api/csv/inspect":
            nc = s.models[b["model"]]["nc"] if b.get("model") in s.models else b.get("nc")
            return dict(files=sc.inspect_csvs(sc.expand_csv_paths(b.get("paths")), nc))
        elif path == "/api/robot/add":
            mid = b.get("model") or s.add_model(b["urdf"])
            r = s.add_robot(mid, sc.expand_csv_paths(b.get("csvs")), alias=b.get("alias"))
            return self.state() | dict(robot=r["id"])
        elif path == "/api/robot/update":
            s.update_robot(b["robot"], alias=b.get("alias"), active=b.get("active"))
        elif path == "/api/robot/delete":
            s.delete_robot(b["robot"])
        elif path == "/api/model/delete":
            s.delete_model(b["model"])
        elif path == "/api/dataset/add":
            added, skipped = s.add_datasets(b["robot"], sc.expand_csv_paths(b.get("csvs")))
            return self.state() | dict(added=[d["id"] for d in added], skipped=skipped)
        elif path == "/api/dataset/delete":
            s.delete_dataset(b["robot"], b["dataset"])
        elif path == "/api/run":
            s.run()
        elif path == "/api/save":
            written, entry = s.save(b.get("items"), force=bool(b.get("force")), log=b.get("log"), draft=b.get("draft"))
            return dict(written=written, entry=entry, scene=s.public())
        elif path == "/api/draft/archive":
            return dict(backup=s.archive_draft())
        elif path == "/api/draft":
            s.write_draft(b.get("draft"))
            return dict(ok=True)
        elif path == "/api/recycle/empty":
            s.empty_recycle()
        elif path == "/api/export":
            group = b.get("group")
            if not isinstance(group, str) or not group.strip():
                raise sc.SceneError("没有选中的动作组")
            items = b.get("items")
            if not isinstance(items, list) or not all(isinstance(x, dict) for x in items):
                raise sc.SceneError("导出参数无效")
            return scene_export.build(s, group, items, self.vendor_dir, self.web_dir)
        elif path == "/api/export/open":
            p = b.get("path")
            if not scene_export.export_path_ok(s, p):
                raise sc.SceneError("只能打开本场景「导出」文件夹里的 HTML")
            p = Path(p).resolve()
            open_external(str(p.parent) if b.get("folder") else p.as_uri())
            return dict(ok=True)
        else:
            raise KeyError(path)
        return self.state()

    def dialog_call(self, b):
        if self.dialog is None:
            raise NoDialog()
        kind = b.get("kind")
        if kind not in ("urdf", "csv", "scene_dir", "dir"):
            raise sc.SceneError("未知对话框类型")
        start = b.get("start") or self.history.start(kind)
        paths = self.dialog(kind, b.get("title") or "", start) or []
        self.history.remember(kind, paths)
        return dict(paths=paths)

    def index_html(self):
        html = (self.web_dir / "index.html").read_text(encoding="utf-8")
        boot = json.dumps(dict(token=self.token, mode=self.mode, version=self.version), ensure_ascii=False)
        return html.replace("<!--BOOT-->", f"<script>window.BOOT={boot};</script>", 1).encode("utf-8")


def make_handler(svc):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            pass

        def send(self, code, body, ctype="application/json; charset=utf-8"):
            if not isinstance(body, (bytes, bytearray)):
                body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def file(self, folder, rel):
            p = Path(folder) / rel
            if not sc.inside(p, folder) or not p.is_file():
                return self.send(404, dict(error="not found"))
            return self.send(200, p.read_bytes(), CTYPES.get(p.suffix.lower(), "application/octet-stream"))

        def host_ok(self):
            host = self.headers.get("Host", "")
            return host in (f"127.0.0.1:{svc.port}", f"localhost:{svc.port}")

        def authed(self, q):
            tok = self.headers.get("X-Token") or (q.get("t") or [""])[0]
            return secrets.compare_digest(tok.encode(), svc.token.encode())

        def route(self, method):
            u = urllib.parse.urlparse(self.path)
            q = urllib.parse.parse_qs(u.query)
            path = urllib.parse.unquote(u.path)
            if not self.host_ok():
                return self.send(403, dict(error="bad host"))
            if method == "GET" and not path.startswith("/api/"):
                if path in ("/", "/index.html"):
                    return self.send(200, svc.index_html(), CTYPES[".html"])
                if path.startswith("/static/"):
                    return self.file(svc.web_dir, path[len("/static/"):])
                if path.startswith("/vendor/"):
                    return self.file(svc.vendor_dir, path[len("/vendor/"):])
                return self.send(404, dict(error="not found"))
            if not self.authed(q):
                return self.send(403, dict(error="bad token"))
            svc.last_seen = time.monotonic()
            body = {}
            if method == "POST":
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n) if n else b"{}"
                try:
                    body = json.loads(raw.decode("utf-8") or "{}")
                except ValueError:
                    return self.send(400, dict(error="请求不是 JSON"))
            try:
                if method == "POST" and path == "/api/dialog":
                    return self.send(200, svc.dialog_call(body))  # 不持锁：等待用户选择期间别的请求照常
                if method == "POST" and path == "/api/app/quit":
                    self.send(200, dict(ok=True))
                    svc.shutdown()
                    if svc.on_quit:
                        svc.on_quit()
                    return None
                with svc.lock:
                    if method == "GET" and path.startswith("/api/mesh/"):
                        mid, _, rel = path[len("/api/mesh/"):].partition("/")
                        src = svc.scene.mesh_file(mid, rel)
                        return self.send(200, Path(src).read_bytes(), "application/octet-stream")
                    res = svc.get(path, q) if method == "GET" else svc.post(path, body)
                return self.send(200, res)
            except NoDialog:
                return self.send(501, dict(error="浏览器模式没有系统文件对话框，请直接输入路径"))
            except sc.Conflict as e:
                return self.send(409, dict(error=str(e), files=e.files))
            except (sc.SceneError, um.ModelError) as e:
                return self.send(400, dict(error=str(e)))
            except KeyError as e:
                return self.send(404 if str(e).strip("'").startswith("/api") else 400, dict(error=f"缺少或未知：{e}"))
            except (OSError, ValueError, TypeError) as e:
                traceback.print_exc()
                return self.send(400, dict(error=f"{type(e).__name__}: {e}"))
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                return self.send(500, dict(error=f"内部错误 {type(e).__name__}: {e}"))

        def do_GET(self):
            self.route("GET")

        def do_POST(self):
            self.route("POST")

    return H


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False


def start(svc, port=0):
    srv = Server(("127.0.0.1", port), make_handler(svc))
    svc.port = srv.server_address[1]
    th = threading.Thread(target=srv.serve_forever, name="scene-http", daemon=True)
    th.start()
    return srv, th


if __name__ == "__main__":
    print("请运行 app_main.py", file=sys.stderr)
