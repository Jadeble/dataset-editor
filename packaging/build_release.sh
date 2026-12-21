#!/usr/bin/env bash
# 打包发行版（在 Ubuntu 22.04 x86_64 上运行）：
#   bash packaging/build_release.sh            先跑测试，再用 PyInstaller 打包，最后打成压缩包
#   bash packaging/build_release.sh --force    覆盖 dist/ 里同版本的旧压缩包
# 输出：dist/dataset-editor-<版本>-linux-x86_64.tar.gz 和同名 .sha256
#       解压后是一个「数据集修改器/」文件夹：run.sh 直接运行，install-desktop.sh 添加桌面图标。
# 需要：uv、binutils（readelf），可选 node（跑前端测试）。构建缓存放在临时目录，不写进仓库。
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
cd "$ROOT"
NAME="数据集修改器"
VERSION="$(sed -n 's/^version *= *"\(.*\)"/\1/p' pyproject.toml | head -n 1)"
ARCH="$(uname -m)"
ASSET="dataset-editor-$VERSION-linux-$ARCH.tar.gz"
OUT="$ROOT/dist/$ASSET"

FORCE=0
for a in "$@"; do
  case "$a" in
    --force) FORCE=1 ;;
    *) echo "用法：$0 [--force]" >&2; exit 2 ;;
  esac
done
[ "$(uname -s)" = "Linux" ] || { echo "只能在 Linux 上打包" >&2; exit 1; }
[ -n "$VERSION" ] || { echo "读不到 pyproject.toml 里的 version" >&2; exit 1; }
command -v readelf >/dev/null || { echo "缺少 readelf，请先 sudo apt install binutils" >&2; exit 1; }
if [ -e "$OUT" ] && [ "$FORCE" = 0 ]; then
  echo "已存在 $OUT；要重新生成请加 --force" >&2
  exit 1
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/dataset-editor-build.XXXXXX")"
echo "构建目录：$WORK"

echo "== 测试 =="
uv sync --group build
uv run python -m unittest discover -s tests
if command -v node >/dev/null; then
  node tests/test_scene_smoothing.js
  node tests/test_motion_tools.js
  node tests/test_import_plan.js
  node tests/test_guide.js
else
  echo "（没有 node，跳过前端测试）"
fi

echo "== PyInstaller =="
uv run pyinstaller --noconfirm --log-level WARN \
  --distpath "$WORK/dist" --workpath "$WORK/build" packaging/dataset-editor.spec
APP="$WORK/dist/$NAME"
[ -f "$APP/$NAME" ] || { echo "打包失败：没有生成 $APP/$NAME" >&2; exit 1; }

echo "== 组装发行文件夹 =="
install -m 755 packaging/run.sh packaging/install-desktop.sh "$APP/"
install -m 644 LICENSE README.md THIRD_PARTY_NOTICES.md "$APP/"
cp -r examples "$APP/examples"
mkdir -p "$APP/licenses"
install -m 644 src/vendor/LICENSE-three.js.txt "$APP/licenses/three.js-MIT.txt"
SITE="$(uv run python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"
install -m 644 "$SITE"/pyinstaller-*.dist-info/licenses/COPYING.txt "$APP/licenses/PyInstaller-COPYING.txt"
for f in LGPL-3 GPL-3; do   # Qt / PySide6 按 LGPLv3 使用；LGPLv3 引用了 GPLv3 的条款，两份都附上
  if [ -f "/usr/share/common-licenses/$f" ]; then
    install -m 644 "/usr/share/common-licenses/$f" "$APP/licenses/$f.txt"
  else
    echo "警告：没有 /usr/share/common-licenses/$f，请手动把许可证全文放进 licenses/" >&2
  fi
done
PYLIC="$(uv run python -c 'import sys, pathlib; b = pathlib.Path(sys.base_prefix); c = [b / f"lib/python{sys.version_info[0]}.{sys.version_info[1]}/LICENSE.txt", b / f"share/doc/python{sys.version_info[0]}.{sys.version_info[1]}/copyright"]; print(next((str(p) for p in c if p.is_file()), ""))')"
if [ -n "$PYLIC" ]; then
  install -m 644 "$PYLIC" "$APP/licenses/Python-LICENSE.txt"
else
  echo "警告：没找到 Python 的许可证文件，请手动放进 licenses/" >&2
fi
chmod 755 "$APP/$NAME" "$APP/_internal/PySide6/Qt/libexec/QtWebEngineProcess"

echo "== 自测（用示例数据编辑和保存，再离屏启动发行版） =="
QT_QPA_PLATFORM=offscreen uv run python tests/studio_smoke.py "$APP/_internal"
QT_QPA_PLATFORM=offscreen "$APP/run.sh" --scenes-dir "$WORK/selftest/场景" --self-test "$WORK/selftest/shot.png"
[ ! -e "$APP/场景" ] || { echo "自测在发行文件夹里留下了 场景/" >&2; exit 1; }

echo "== 打包 =="
tar -C "$WORK/dist" --owner=0 --group=0 --numeric-owner --sort=name -czf "$WORK/$ASSET" "$NAME"
mkdir -p "$ROOT/dist"
mv -f "$WORK/$ASSET" "$OUT"
(cd "$ROOT/dist" && sha256sum "$ASSET" > "$ASSET.sha256")

echo
du -sh "$APP"
ls -l "$OUT"
cat "$OUT.sha256"
echo "完成。把 $ASSET 和 .sha256 上传到 GitHub Releases。构建临时目录可删除：$WORK"
