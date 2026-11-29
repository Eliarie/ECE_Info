#!/bin/zsh
# 在国内电脑上补抓省级/城市教育主管部门（这些站点拒绝 GitHub 境外服务器）。
# 由 launchd 在登录/开机和每天 9:00 触发；电脑睡眠错过的 9:00 会在唤醒后补跑。
# 同一天成功跑过就跳过，所以一天里多次开机也只抓一次。
#
# 安装/卸载见 HANDOFF.md「国内省市来源本机定时抓取」。

set -u
REPO="${0:A:h:h}"
STATE_DIR="$HOME/Library/Application Support/ece-scraper"
PYTHON="$STATE_DIR/venv/bin/python"
STAMP="$STATE_DIR/last_success_date"
TODAY="$(TZ=Asia/Shanghai date +%F)"

mkdir -p "$STATE_DIR"
echo "=== $(date '+%F %T') 国内省市来源补抓 ==="

if [[ -f "$STAMP" && "$(cat "$STAMP")" == "$TODAY" ]]; then
  echo "今天（$TODAY）已成功抓过，跳过"
  exit 0
fi

# 刚开机或刚唤醒时网络可能还没连上，最多等 2 分钟
for _ in {1..12}; do
  if /usr/bin/curl -s -o /dev/null -m 5 https://www.moe.gov.cn/; then break; fi
  sleep 10
done

cd "$REPO" || exit 1
if "$PYTHON" -W ignore scripts/fetch_policy.py --local-sites; then
  echo "$TODAY" > "$STAMP"
  echo "完成"
else
  echo "失败，下次开机或明天 9:00 再试"
  exit 1
fi
