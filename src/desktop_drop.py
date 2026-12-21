"""Qt 桌面窗口接收文件管理器拖放。只传本地路径，在网页中预览，绝不移动源文件。"""
import json

from PySide6.QtCore import Qt
from PySide6.QtWebEngineWidgets import QWebEngineView


class ImportView(QWebEngineView):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setAcceptDrops(True)
        self._file_drag = False

    @staticmethod
    def _paths(event):
        return [u.toLocalFile() for u in event.mimeData().urls() if u.isLocalFile()]

    def _send(self, action, value):
        # JSON 编码也处理引号、换行及 Unicode 分隔字符。
        self.page().runJavaScript(f"window.BatchImport?.{action}({json.dumps(value)})")

    def dragEnterEvent(self, event):
        if self._paths(event):
            self._file_drag = True
            self._send("drag", True)
            event.setDropAction(Qt.CopyAction)
            event.accept()
        else:
            super().dragEnterEvent(event)

    def dragMoveEvent(self, event):
        if self._file_drag:
            event.setDropAction(Qt.CopyAction)
            event.accept()
        else:
            super().dragMoveEvent(event)

    def dragLeaveEvent(self, event):
        if self._file_drag:
            self._file_drag = False
            self._send("drag", False)
            event.accept()
        else:
            super().dragLeaveEvent(event)

    def dropEvent(self, event):
        paths = self._paths(event)
        if self._file_drag or paths:
            self._file_drag = False
            self._send("drag", False)
            if paths:
                self._send("drop", paths)
            event.setDropAction(Qt.CopyAction)
            event.accept()
        else:
            super().dropEvent(event)
