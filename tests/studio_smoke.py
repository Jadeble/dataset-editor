"""用真实网页与本地 API 走一遍编辑流程。只在临时目录建立示例场景。

    uv run python tests/studio_smoke.py
    uv run python tests/studio_smoke.py <解压后的程序目录>/_internal
"""
import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from PySide6.QtCore import QCoreApplication, QEvent, QEventLoop, QTimer, QUrl, Qt  # noqa: E402
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings  # noqa: E402
from PySide6.QtWebEngineWidgets import QWebEngineView  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

import app_main  # noqa: E402
import scene_server  # noqa: E402


class TestPage(QWebEnginePage):
    def javaScriptConsoleMessage(self, level, message, line, url):
        if level == QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel:
            self.errors.append(f"{url}:{line} {message}")


def check_browser(svc):
    loop = QEventLoop()
    view = QWebEngineView()
    page = TestPage(view)
    page.errors = []
    view.setPage(page)
    view.settings().setAttribute(QWebEngineSettings.WebGLEnabled, True)
    view.resize(1366, 768)
    scenario = Path(__file__).with_suffix(".js").read_text(encoding="utf-8")
    result = []

    def loaded(ok):
        if not ok:
            page.errors.append("无法加载编辑器")
            loop.quit()
            return
        page.runJavaScript(scenario)

    def received(value):
        if value:
            result.append(value)
            loop.quit()

    poll = QTimer()
    poll.timeout.connect(lambda: page.runJavaScript("window.testResult || ''", 0, received))
    timeout = QTimer()
    timeout.setSingleShot(True)
    timeout.timeout.connect(loop.quit)
    view.loadFinished.connect(loaded)
    view.load(QUrl(f"http://127.0.0.1:{svc.port}/"))
    view.show()
    poll.start(100)
    timeout.start(45000)
    loop.exec()
    poll.stop()
    timeout.stop()
    errors = page.errors
    view.close()
    view.deleteLater()
    QCoreApplication.sendPostedEvents(None, QEvent.DeferredDelete)
    if result != ["ok"] or errors:
        raise RuntimeError("\n".join((result or ["界面测试超时"]) + errors))


def main():
    QApplication.setAttribute(Qt.AA_ShareOpenGLContexts)
    app = QApplication([sys.argv[0]])
    resource = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else app_main.resource_dir()
    with tempfile.TemporaryDirectory(prefix="studio_smoke_") as tmp:
        def dialog(kind, title, start):
            if kind == "csv":
                return [str(ROOT / "examples/data/DEMO_WAVE_P1.csv")]
            if kind == "dir":
                return [str(ROOT / "examples/data")]
            raise AssertionError(f"意外的选择框 {kind}")

        svc = scene_server.Service(Path(tmp) / "场景", resource / "web", resource / "vendor",
                                   mode="qt", version=app_main.VERSION, config_dir=tmp, dialog=dialog)
        scene = svc.scene
        mid = scene.add_model(ROOT / "examples/toy_robot/toy_robot.urdf")
        for idx in (1, 2):
            scene.add_robot(mid, [str(ROOT / f"examples/data/DEMO_{g}_P{idx}.csv") for g in ("WAVE", "SQUAT")])
        scene.run()
        server, _ = scene_server.start(svc, 0)
        try:
            check_browser(svc)
            app.processEvents()
        finally:
            server.shutdown()
            server.server_close()
            svc.shutdown()
    print("studio smoke ok")


if __name__ == "__main__":
    main()
