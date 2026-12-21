# 第三方组件声明

本项目自身的代码按 [MITNC-1.0](LICENSE) 发布。下列第三方组件保留各自的许可证和版权声明。

发行压缩包里还包含下列第三方组件。各组件的版权归原作者所有，按各自的许可证使用；许可证全文在发行版的 `licenses/` 文件夹里。

## three.js r128（MIT）

- 文件：`src/vendor/three.min.js`、`OrbitControls.js`、`STLLoader.js`（发行版在 `_internal/vendor/`）。导出的对比 HTML 里也内嵌了这几个文件。
- 版权：Copyright © 2010-2021 three.js authors
- 许可证：MIT，见 `src/vendor/LICENSE-three.js.txt`（发行版：`licenses/three.js-MIT.txt`）
- 主页：https://threejs.org/

## Qt 6 / Qt for Python（PySide6、Shiboken6）6.12.0（LGPL-3.0）

- 文件：发行版的 `_internal/PySide6/`、`_internal/shiboken6/`
- 版权：Copyright © The Qt Company Ltd. 及其他贡献者
- 许可证：本程序按 **GNU LGPL v3** 使用 Qt 和 PySide6（它们也可按 GPL v2/v3 获得）。全文见 `licenses/LGPL-3.txt`；LGPL v3 引用了 GPL v3 的条款，因此一并附上 `licenses/GPL-3.txt`。
- 这些库以未修改的共享库形式随程序分发。你可以用同版本、自行编译的 Qt / PySide6 替换 `_internal/PySide6/` 里的对应文件，然后运行程序。
- 源代码：
  - Qt：https://download.qt.io/official_releases/qt/
  - PySide6：https://download.qt.io/official_releases/QtForPython/ 和 https://code.qt.io/cgit/pyside/pyside-setup.git/

### Qt WebEngine 与 Chromium

Qt WebEngine 内含 Chromium 及其依赖的大量开源组件（BSD、MIT、Apache-2.0、LGPL、MPL 等许可证）。完整清单见 Qt 官方文档：https://doc.qt.io/qt-6/qtwebengine-licensing.html

## Python 3.10（PSF License）

- 文件：发行版 `_internal/` 里的 Python 解释器库和标准库
- 版权：Copyright © 2001-2023 Python Software Foundation 及其他
- 许可证：Python Software Foundation License，见 `licenses/Python-LICENSE.txt`

## PyInstaller 6.22.3（引导程序：GPL-2.0-or-later 附例外条款）

- 发行版的可执行文件 `数据集修改器` 由 PyInstaller 的引导程序生成。
- PyInstaller 按 GPL v2 或更高版本授权，并附有「引导程序例外」：允许用它打包的程序以任意许可证分发。全文见 `licenses/PyInstaller-COPYING.txt`。
- 主页：https://pyinstaller.org/

## 系统库

PyInstaller 还会把构建机（Ubuntu 22.04）上的少量系统库一起打包进 `_internal/`，例如 libffi、zlib、OpenSSL 和 libexpat。它们沿用 Ubuntu 软件包各自的许可证，许可证可在 Ubuntu 的 `/usr/share/doc/<软件包>/copyright` 中查到。
