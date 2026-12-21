"""数据集修改器入口：Qt 窗口（PySide6 + QtWebEngine）或 dev 浏览器模式。

  uv run src/app_main.py                                 # 桌面窗口
  uv run src/app_main.py --dev-browser --port 8790       # 只起服务，用浏览器打开
  --scenes-dir DIR   场景存放目录（默认：程序目录/场景）
  --self-test PNG    页面就绪后截图并退出（检查打包和 WebGL）
  --software-gl      关闭 GPU，用软件渲染（WebGL 出问题时排查用）
  --version          显示版本号

Qt ≥ 6.5 的 X11（xcb）窗口需要系统库 libxcb-cursor0（sudo apt install libxcb-cursor0）。
缺这个库时不会崩溃：改用默认浏览器打开同一个页面，文件选择用 zenity 系统对话框。
"""
import argparse
import concurrent.futures
import ctypes.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import scene_server  # noqa: E402

APP_NAME = "数据集修改器"
APP_ID = "dataset-editor"        # 桌面文件名 / WM_CLASS 用的英文名
VERSION = "2.2.0"                # 与 pyproject.toml 的 version 保持一致（测试会检查）
FROZEN = getattr(sys, "frozen", False)
XCB_HINT = "缺少系统库 libxcb-cursor0，无法打开程序窗口。\n在终端运行下面的命令安装后，再重新打开程序：\n\n    sudo apt install libxcb-cursor0"
IDLE_EXIT = 300  # 浏览器后备模式：页面 5 分钟没有任何请求（标签页已关）就退出


def program_dir():
    """场景/ 所在目录：打包后为可执行文件旁边；开发时为仓库根目录（src/ 的上一级）。"""
    return Path(sys.executable).resolve().parent if FROZEN else HERE.parent


def resource_dir():
    """web/ 和 vendor/ 所在目录：打包后为 _internal/；开发时为 src/。"""
    return Path(getattr(sys, "_MEIPASS", HERE))


def vendor_dir():
    return resource_dir() / "vendor"


def qt_platform():
    p = os.environ.get("QT_QPA_PLATFORM", "").split(";")[0].strip()
    if p:
        return p
    return "wayland" if os.environ.get("XDG_SESSION_TYPE") == "wayland" and os.environ.get("WAYLAND_DISPLAY") else "xcb"


def xcb_cursor_missing():
    """只查系统库索引（ldconfig），不加载任何库。"""
    return qt_platform() == "xcb" and not ctypes.util.find_library("xcb-cursor")


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenes-dir")
    ap.add_argument("--dev-browser", action="store_true")
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--self-test", metavar="PNG")
    ap.add_argument("--software-gl", action="store_true")
    ap.add_argument("--version", action="version", version=f"{APP_NAME} {VERSION}")
    return ap.parse_args(argv)


def make_service(args, mode, dialog=None, on_quit=None):
    scenes = Path(args.scenes_dir).expanduser().resolve() if args.scenes_dir else program_dir() / "场景"
    return scene_server.Service(scenes, resource_dir() / "web", vendor_dir(), mode=mode, dialog=dialog,
                                on_quit=on_quit, version=VERSION)


def run_browser(args):
    svc = make_service(args, "browser")
    srv, th = scene_server.start(svc, args.port or 8790)
    print(f"场景目录：{svc.scenes_dir}\n打开 http://127.0.0.1:{svc.port}/   （Ctrl+C 退出）", flush=True)
    try:
        th.join()
    except KeyboardInterrupt:
        pass
    finally:
        svc.shutdown()
        srv.shutdown()


def zenity_dialog(kind, title, start):
    """浏览器后备模式的文件对话框（系统自带的 zenity）。"""
    cmd = [shutil.which("zenity") or "zenity", "--file-selection", f"--title={title or '选择'}"]
    if kind == "urdf":
        cmd += ["--file-filter=URDF | *.urdf *.URDF *.xml *.XML", "--file-filter=所有文件 | *"]
    elif kind == "csv":
        cmd += ["--multiple", "--separator=\n", "--file-filter=CSV | *.csv *.CSV", "--file-filter=所有文件 | *"]
    else:
        cmd += ["--directory"]
    if start:
        cmd.append(f"--filename={str(start).rstrip('/')}/")
    r = subprocess.run(cmd, capture_output=True, text=True, env=scene_server.clean_env())
    return [p for p in r.stdout.strip().split("\n") if p] if r.returncode == 0 else []


def run_fallback(args):
    """缺 libxcb-cursor0：提示安装，并改用默认浏览器打开。"""
    print(XCB_HINT, file=sys.stderr, flush=True)
    zen = shutil.which("zenity")
    if zen:
        subprocess.run([zen, "--warning", "--no-wrap", f"--title={APP_NAME}",
                        f"--text={XCB_HINT}\n\n现在先改用浏览器打开（功能相同；关闭浏览器标签页 5 分钟后程序自动退出）。"],
                       env=scene_server.clean_env())
    done = []
    svc = make_service(args, "fallback", dialog=zenity_dialog if zen else None, on_quit=lambda: done.append(1))
    srv, th = scene_server.start(svc, args.port)
    url = f"http://127.0.0.1:{svc.port}/"
    print(f"场景目录：{svc.scenes_dir}\n已在浏览器中打开 {url}", flush=True)
    scene_server.open_external(url)
    try:
        while not done and time.monotonic() - svc.last_seen < IDLE_EXIT:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        svc.shutdown()
        srv.shutdown()
    return 0


def run_qt(args):
    if args.software_gl:
        os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = (os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "") + " --disable-gpu").strip()
    from PySide6.QtCore import QObject, Qt, QTimer, QUrl, Signal, Slot
    from PySide6.QtGui import QIcon
    from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
    from desktop_drop import ImportView
    from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow, QMessageBox

    QApplication.setAttribute(Qt.AA_ShareOpenGLContexts)
    app = QApplication(sys.argv[:1])
    app.setApplicationName(APP_NAME)
    app.setApplicationVersion(VERSION)
    app.setDesktopFileName(APP_ID)
    icon = resource_dir() / "web" / "icon.svg"
    if icon.exists():
        app.setWindowIcon(QIcon(str(icon)))

    class Bridge(QObject):
        ask = Signal(object)
        quit = Signal()

        def __init__(self):
            super().__init__()
            self.ask.connect(self.on_ask, Qt.QueuedConnection)

        @Slot(object)
        def on_ask(self, job):
            kind, title, start, fut = job
            try:
                if kind == "urdf":
                    p, _ = QFileDialog.getOpenFileName(win, title or "选择机器人 URDF", start, "URDF (*.urdf *.URDF *.xml *.XML);;所有文件 (*)")
                    res = [p] if p else []
                elif kind == "csv":
                    res, _ = QFileDialog.getOpenFileNames(win, title or "选择数据集 CSV（可多选）", start, "CSV (*.csv *.CSV);;所有文件 (*)")
                else:
                    p = QFileDialog.getExistingDirectory(win, title or "选择文件夹", start)
                    res = [p] if p else []
                fut.set_result(res)
            except Exception as e:  # noqa: BLE001
                fut.set_exception(e)

    bridge = Bridge()

    def dialog(kind, title, start):
        fut = concurrent.futures.Future()
        bridge.ask.emit((kind, title, start, fut))
        return fut.result()

    svc = make_service(args, "qt", dialog=dialog, on_quit=lambda: bridge.quit.emit())
    srv, _ = scene_server.start(svc, args.port)

    class Page(QWebEnginePage):
        def javaScriptConsoleMessage(self, level, msg, line, src):
            if level != QWebEnginePage.JavaScriptConsoleMessageLevel.InfoMessageLevel or args.self_test:
                print(f"[页面] {msg}  ({src}:{line})", file=sys.stderr)

        def acceptNavigationRequest(self, url, nav_type, is_main):
            return url.host() == "127.0.0.1" and url.port() == svc.port

        def createWindow(self, _type):
            return None

    class Win(QMainWindow):
        def __init__(self):
            super().__init__()
            self.allow_close = False
            self.view = ImportView(self)
            self.view.setPage(Page(self.view))
            st = self.view.settings()
            st.setAttribute(QWebEngineSettings.WebGLEnabled, True)
            st.setAttribute(QWebEngineSettings.Accelerated2dCanvasEnabled, True)
            st.setAttribute(QWebEngineSettings.LocalStorageEnabled, True)
            self.setCentralWidget(self.view)
            self.setWindowTitle(APP_NAME)
            self.resize(1600, 960)
            self.view.load(QUrl(f"http://127.0.0.1:{svc.port}/"))

        def force_close(self):
            self.allow_close = True
            self.close()

        def closeEvent(self, ev):
            if self.allow_close:
                svc.shutdown()
                ev.accept()
                return
            ev.ignore()
            answered = []

            def cb(res):
                answered.append(True)
                if not res:
                    self.force_close()

            self.view.page().runJavaScript("window.APP && APP.requestClose ? APP.requestClose() : false", 0, cb)

            def watchdog():
                if not answered and not self.allow_close:
                    r = QMessageBox.question(self, APP_NAME, "页面没有响应。直接退出？未保存的编辑会丢失（草稿已自动保存的除外）。")
                    if r == QMessageBox.Yes:
                        self.force_close()
            QTimer.singleShot(3000, watchdog)

    win = Win()
    bridge.quit.connect(win.force_close)

    if args.self_test:
        out = Path(args.self_test).resolve()
        state = dict(n=0)

        def poll():
            state["n"] += 1

            def got(ready):
                ok = False
                try:
                    ok = bool(ready) and json.loads(ready).get("ok") is True
                except ValueError:
                    pass
                if ready or state["n"] > 150:
                    def shot():
                        win.view.grab().save(str(out))
                        print(f"self-test: ready={ready or None} 截图 {out}", flush=True)
                        app.exit(0 if ok else 1)
                    QTimer.singleShot(800, shot)
                else:
                    QTimer.singleShot(200, poll)
            win.view.page().runJavaScript("window.__ready ? JSON.stringify(window.__ready) : ''", 0, got)
        QTimer.singleShot(500, poll)

    win.show()
    code = app.exec()
    svc.shutdown()
    srv.shutdown()
    return code


def main():
    args = parse_args()
    if args.dev_browser:
        return run_browser(args)
    if xcb_cursor_missing():
        if args.self_test:
            print(XCB_HINT + "\n（自测可加环境变量 QT_QPA_PLATFORM=offscreen）", file=sys.stderr)
            return 2
        return run_fallback(args)
    return run_qt(args)


if __name__ == "__main__":
    sys.exit(main() or 0)
