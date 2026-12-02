#!/bin/zsh
# 在国内电脑上手动抓国内政策：中国政府网、教育部、省级/城市教育主管部门
# （省市站点拒绝 GitHub 境外服务器）。政策很久才更新，不定时跑；有新政策消息时手动执行：
#   zsh scripts/local_domestic_scrape.sh
# 日志直接输出到终端。

set -u
REPO="${0:A:h:h}"
PYTHON="$HOME/Library/Application Support/ece-scraper/venv/bin/python"

echo "=== $(date '+%F %T') 国内政策来源抓取 ==="
cd "$REPO" || exit 1
"$PYTHON" -W ignore scripts/fetch_policy.py --scope domestic
