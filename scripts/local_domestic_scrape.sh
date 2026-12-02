#!/bin/zsh
# 在国内电脑上手动补抓省级/城市教育主管部门（这些站点拒绝 GitHub 境外服务器）。
# 政策更新慢，不再每天定时跑；有新政策消息时手动执行：
#   zsh scripts/local_domestic_scrape.sh
# 日志直接输出到终端。

set -u
REPO="${0:A:h:h}"
PYTHON="$HOME/Library/Application Support/ece-scraper/venv/bin/python"

echo "=== $(date '+%F %T') 国内省市来源补抓 ==="
cd "$REPO" || exit 1
"$PYTHON" -W ignore scripts/fetch_policy.py --local-sites
