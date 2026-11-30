#!/usr/bin/env bash
# 给数据集修改器添加桌面图标和应用菜单项（Ubuntu 22.04 / GNOME）。
#   ./install-desktop.sh            生成启动器：桌面上的「数据集修改器」+ 应用菜单（~/.local/share/applications）
#   ./install-desktop.sh --remove   删除本脚本生成的启动器（程序文件和场景都不动）
# 启动器里写的是本文件夹的绝对路径：整个文件夹搬到别处后，在新位置重新运行一次。
set -euo pipefail

NAME="数据集修改器"
APP_ID="dataset-editor"          # 与程序里的 desktopFileName 一致（Wayland 下靠它匹配图标）
DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
EXE="$DIR/$NAME"
ICON="$DIR/_internal/web/icon.svg"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESK="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
if [ -z "$DESK" ] || [ "$DESK" = "$HOME" ]; then
  DESK="$HOME/Desktop"
fi
MENU_FILE="$APPS/$APP_ID.desktop"
DESK_FILE="$DESK/$NAME.desktop"
MARK="X-Dataset-Editor-Launcher=true"   # 用来识别「本脚本生成的」启动器，删除时只删带这个标记的

ours() { [ -f "$1" ] && grep -qx "$MARK" "$1"; }

if [ "${1:-}" = "--remove" ] || [ "${1:-}" = "--uninstall" ]; then
  for f in "$MENU_FILE" "$DESK_FILE"; do
    if ours "$f"; then
      rm -f -- "$f"
      echo "已删除 $f"
    elif [ -e "$f" ]; then
      echo "跳过 $f（不是本脚本生成的）"
    fi
  done
  command -v update-desktop-database >/dev/null && update-desktop-database "$APPS" 2>/dev/null || true
  exit 0
fi
if [ $# -gt 0 ]; then
  echo "用法：$0 [--remove]" >&2
  exit 2
fi

if [ ! -f "$EXE" ]; then
  echo "找不到 $EXE —— 请在解压出来的「数据集修改器」文件夹里运行本脚本。" >&2
  exit 1
fi
case "$DIR" in
  *[\"\`\$\\%]*)
    echo "程序所在路径含有 \" \` \$ \\ % 这类字符，桌面启动器写不进去，请把文件夹移到普通路径下：$DIR" >&2
    exit 1 ;;
esac
if [ ! -x "$EXE" ]; then
  chmod u+x "$EXE"
fi
if [ -f "$DIR/_internal/PySide6/Qt/libexec/QtWebEngineProcess" ] && [ ! -x "$DIR/_internal/PySide6/Qt/libexec/QtWebEngineProcess" ]; then
  chmod u+x "$DIR/_internal/PySide6/Qt/libexec/QtWebEngineProcess"
fi

entry() {
  cat <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=$NAME
Name[zh_CN]=$NAME
Comment=导入 URDF 机器人和 CSV 动作数据，逐帧查看、修改和平滑
Exec="$EXE"
Path=$DIR
Icon=$ICON
Terminal=false
StartupNotify=true
StartupWMClass=$NAME
Categories=Graphics;Development;
$MARK
EOF
}

install_one() {  # $1 = 目标文件
  if [ -e "$1" ] && ! ours "$1"; then
    echo "  跳过 $1（已存在同名文件，不是本脚本生成的）"
    return
  fi
  mkdir -p "$(dirname "$1")"
  entry > "$1"
  chmod +x "$1"
  # 让 GNOME 把它当作可信启动器（相当于右键「允许运行」）
  gio set "$1" metadata::trusted true 2>/dev/null || true
  echo "  $1"
}

echo "已生成启动器："
install_one "$MENU_FILE"
if [ -d "$DESK" ]; then
  install_one "$DESK_FILE"
else
  echo "  （没有找到桌面文件夹 $DESK，只加到了应用菜单）"
fi
command -v update-desktop-database >/dev/null && update-desktop-database "$APPS" 2>/dev/null || true

LIBS="$(ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null || true)"
case "$LIBS" in
  *libxcb-cursor.so.0*) ;;
  *)
    echo
    echo "提示：系统缺少 libxcb-cursor0，程序会改用浏览器打开界面。想用独立窗口请运行："
    echo "    sudo apt install libxcb-cursor0" ;;
esac
echo
echo "完成。在应用菜单搜索「$NAME」，或双击桌面图标打开；"
echo "若桌面图标显示为文本文件，右键它选「允许运行」。删除启动器：$0 --remove"
