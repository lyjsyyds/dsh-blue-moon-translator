#!/bin/sh
# 手机端（dsh-go / web profile）一键安装：装包 + 登记 bundles + 自检。
# 用法：sh install-mobile.sh <tgz 路径或 URL> [profile]
#   profile 默认 web；dsh-go 的 profile 名就是 web。
set -eu

TGZ=${1:-}
PROFILE=${2:-web}
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ -z "$TGZ" ]; then
  echo "用法: sh install-mobile.sh <tgz 路径或 URL> [profile]" >&2
  exit 2
fi
if ! command -v dsh >/dev/null 2>&1; then
  echo "找不到 dsh 命令。请在 dsh-go 的终端里执行，或把 dsh 的 bin 目录加进 PATH。" >&2
  exit 2
fi
if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node 命令，无法完成 bundles 登记。装好 Node 后重跑本脚本。" >&2
  exit 2
fi

echo "== 1/3 安装到 profile $PROFILE"
dsh plugin --profile "$PROFILE" add "$TGZ"

echo "== 2/3 登记 dsh.profile.bundles"
node "$HERE/enable.mjs" "$PROFILE"

echo "== 3/3 自检"
node "$HERE/enable.mjs" "$PROFILE" --check

echo
echo "完成。彻底重启 dsh-go（不是返回桌面），新会话里头部会出现「播报·中」。"
