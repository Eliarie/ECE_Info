#!/bin/zsh
# 在国内电脑上补抓省级/城市教育主管部门（这些站点拒绝 GitHub 境外服务器）。
# launchd 每天 19:00 触发；电脑睡眠错过的 19:00 唤醒后补跑；关机错过的，下次开机/登录补跑。
# 每个 19:00 档期只成功抓一次：上一次成功晚于最近一个 19:00 就跳过，一晚多次开机不重复。
#
# 安装/卸载见 HANDOFF.md「国内省市来源本机定时抓取」。

set -u
REPO="${0:A:h:h}"
STATE_DIR="$HOME/Library/Application Support/ece-scraper"
PYTHON="$STATE_DIR/venv/bin/python"
STAMP="$STATE_DIR/last_success_epoch"
SLOT_HOUR=19

mkdir -p "$STATE_DIR"
echo "=== $(date '+%F %T') 国内省市来源补抓 ==="

# 最近一个应跑的档期：今天 19:00（已过）或昨天 19:00
NOW=$(date +%s)
SLOT=$(date -j -v${SLOT_HOUR}H -v0M -v0S +%s)
if (( NOW < SLOT )); then SLOT=$(( SLOT - 86400 )); fi
LAST=$(cat "$STAMP" 2>/dev/null || echo 0)
if [[ "$LAST" == <-> ]] && (( LAST >= SLOT )); then
  echo "最近一个 ${SLOT_HOUR}:00 档期之后已成功抓过（$(date -r "$LAST" '+%F %T')），跳过"
  exit 0
fi

# 刚开机或刚唤醒时网络可能还没连上，最多等 2 分钟
for _ in {1..12}; do
  if /usr/bin/curl -s -o /dev/null -m 5 https://www.moe.gov.cn/; then break; fi
  sleep 10
done

cd "$REPO" || exit 1
if "$PYTHON" -W ignore scripts/fetch_policy.py --local-sites; then
  date +%s > "$STAMP"
  echo "完成"
else
  echo "失败，下次开机或今晚/明晚 ${SLOT_HOUR}:00 再试"
  exit 1
fi
