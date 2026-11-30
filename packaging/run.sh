#!/usr/bin/env bash
# 启动数据集修改器。
#   ./run.sh                      打开程序（场景存在本文件夹的 场景/ 里）
#   ./run.sh --scenes-dir 目录     场景改存到别的目录
#   ./run.sh --software-gl        3D 画面异常时改用软件渲染
#   ./run.sh --version            显示版本号
# 其它参数原样传给程序，见 ./run.sh --help。
set -euo pipefail

DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
EXE="$DIR/数据集修改器"

if [ ! -f "$EXE" ]; then
  echo "找不到 $EXE" >&2
  echo "请在解压出来的「数据集修改器」文件夹里运行本脚本，不要把它单独拷走。" >&2
  exit 1
fi
if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
  echo "本程序只支持 Linux x86_64（在 Ubuntu 22.04 上测试），当前系统：$(uname -s) $(uname -m)" >&2
  exit 1
fi

# 有些解压工具不保留执行权限，这里补上（只改本文件夹里的这两个文件）
for f in "$EXE" "$DIR/_internal/PySide6/Qt/libexec/QtWebEngineProcess"; do
  if [ -f "$f" ] && [ ! -x "$f" ]; then
    chmod u+x "$f"
  fi
done

exec "$EXE" "$@"
