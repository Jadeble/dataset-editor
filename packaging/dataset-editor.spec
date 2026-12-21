# PyInstaller 配置：onedir 打包数据集修改器（Ubuntu 22.04 x86_64）。
# 不直接调用，用同目录的 build_release.sh，它会把结果装进发行压缩包：
#   数据集修改器          可执行文件
#   _internal/            Python、Qt、网页文件
#   场景/                 第一次「运行」后生成，存放所有场景
# 系统缺 libxcb-cursor0 时程序自动改用浏览器打开（不打包外来的 .so）。
# 筛选 Qt 库时用到 readelf（binutils）。
import os
from pathlib import Path

HERE = Path(SPECPATH).resolve()          # noqa: F821  （PyInstaller 注入）
SRC = HERE.parent / "src"
NAME = "数据集修改器"

datas = [(str(p), "web") for p in sorted((SRC / "web").iterdir())
         if p.is_file() and p.suffix in {".html", ".js", ".svg", ".png", ".css"}]
datas += [(str(p), "web/guide") for p in sorted((SRC / "web" / "guide").glob("*.png"))]
datas += [(str(SRC / "vendor" / n), "vendor") for n in ("three.min.js", "OrbitControls.js", "STLLoader.js")]

# 用不到的 Python / Qt 模块（PyInstaller 只分析 import 到的模块，这里再显式排除一遍，防止被间接带进来）
QT_UNUSED = """Qt3DAnimation Qt3DCore Qt3DExtras Qt3DInput Qt3DLogic Qt3DRender QtBluetooth QtCharts QtConcurrent
QtDataVisualization QtDBus QtDesigner QtGraphs QtGraphsWidgets QtHelp QtHttpServer QtLocation QtMultimedia
QtMultimediaWidgets QtNfc QtPdf QtPdfWidgets QtQuick3D QtQuickControls2 QtQuickTest QtQuickWidgets QtRemoteObjects
QtScxml QtSensors QtSerialBus QtSerialPort QtSpatialAudio QtSql QtStateMachine QtSvgWidgets QtTest QtTextToSpeech
QtUiTools QtWebEngineQuick QtWebSockets QtWebView QtXml QtCanvasPainter QtAsyncio""".split()
excludes = ["tkinter", "numpy", "scipy", "unittest", "pydoc", "PySide6.scripts"] + [f"PySide6.{m}" for m in QT_UNUSED]

a = Analysis(                             # noqa: F821
    [str(SRC / "app_main.py")],
    pathex=[str(SRC)],
    binaries=[],
    datas=datas,
    hiddenimports=["scene_server", "scene_core", "scene_export", "urdf_model"],
    hookspath=[],
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

# QtWebEngine 的界面语言包只留中文和英文（其余约 40 MB）；Qt 翻译只留中文
def keep(dest):
    d = dest.replace(os.sep, "/")
    if "/qtwebengine_locales/" in d:
        return Path(d).name in {"zh-CN.pak", "en-US.pak"}
    if "/translations/" in d and d.endswith(".qm"):
        return "_zh_CN" in Path(d).name
    return True

a.datas = [x for x in a.datas if keep(x[0])]


# 不用 QML：去掉 Qt/qml/ 下的插件，再去掉没有任何剩余文件链接到的 Qt 库（约 60 MB，Quick3D / Controls2 等）
def is_qml(dest):
    return "/Qt/qml/" in "/" + dest.replace(os.sep, "/")


def needed(src):
    import re
    import subprocess
    out = subprocess.run(["readelf", "-d", src], capture_output=True, text=True).stdout
    return re.findall(r"\(NEEDED\).*\[(.+?)\]", out)


a.datas = [x for x in a.datas if not is_qml(x[0])]
bins = [x for x in a.binaries if not is_qml(x[0])]
qtlib = lambda dest: dest.replace(os.sep, "/").startswith("PySide6/Qt/lib/")  # noqa: E731
by_name = {}
for x in bins:
    by_name.setdefault(Path(x[0]).name, []).append(x)
seen, stack = set(), [x for x in bins if not qtlib(x[0])]
while stack:
    x = stack.pop()
    if x[0] in seen:
        continue
    seen.add(x[0])
    deps = [Path(x[1]).name] if x[2] == "SYMLINK" else needed(x[1])
    for n in deps:
        stack += by_name.get(n, [])
dropped = [x[0] for x in bins if x[0] not in seen and qtlib(x[0])]
print(f"[spec] 去掉 QML 插件和 {len(dropped)} 个未被链接的 Qt 库")
a.binaries = [x for x in bins if x[0] in seen or not qtlib(x[0])]

pyz = PYZ(a.pure)                         # noqa: F821
exe = EXE(                                # noqa: F821
    pyz, a.scripts, [],
    exclude_binaries=True,
    name=NAME,
    console=False,
    strip=False,
    upx=False,
)
coll = COLLECT(                           # noqa: F821
    exe, a.binaries, a.datas,
    strip=False,
    upx=False,
    name=NAME,
)
