"""
政策与实践网站抓取
覆盖：中国政府网政策文件库（国务院及部门文件）、教育部、31个省级教育主管部门、
补充城市教育局、国际机构（Brookings、Harvard Center on the Developing Child、OMEP）。

流程：列表/检索接口取候选 → 关键词与时间窗筛选 → 跳过库里已有（同链接或同标题）
→ 打开详情页补发布日期、文号和正文摘要，死链不入库 → 写库 → 输出每个来源的健康报告。

  python scripts/fetch_policy.py                    # 日常抓取
  python scripts/fetch_policy.py --dry-run --report /tmp/policy.json   # 只看结果不写库
  python scripts/fetch_policy.py --enrich-existing  # 给库里缺日期/摘要的旧条目补齐
"""

import argparse
import html
import os
import sys
import re
import time
import json
import requests
from bs4 import BeautifulSoup
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from page_extract import (  # noqa: E402
    clean_text,
    extract_detail,
    looks_like_byline,
    normalize_date,
    parse_english_date,
)

# 修复 Windows 控制台编码问题
if sys.platform == 'win32':
    sys.stdout.reconfigure(encoding='utf-8')


def load_dotenv_fallback() -> None:
    """当环境变量缺失时，从项目根目录 .env 读取。"""
    root = Path(__file__).resolve().parent.parent
    env_path = root / ".env"
    if not env_path.exists():
        return

    try:
        for raw in env_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
    except Exception as e:
        print(f"[WARN] 读取 .env 失败: {e}")


load_dotenv_fallback()

supabase = None


def get_supabase():
    """延迟连接数据库，便于离线测试导入本模块。"""
    global supabase
    if supabase is None:
        from supabase import create_client
        supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])
    return supabase

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
}

# 31 个省级行政区的教育主管部门官方入口。
# 统一使用官网入口，再由严格的学前教育关键词规则筛选页面链接；
# 上海在 run() 中优先使用其结构化 JSON API，避免重复抓取。
PROVINCIAL_EDUCATION_SOURCES = [
    ("北京", "北京市教育委员会", "https://jw.beijing.gov.cn/", "https://jw.beijing.gov.cn"),
    ("天津", "天津市教育委员会", "https://jy.tj.gov.cn/", "https://jy.tj.gov.cn"),
    ("河北", "河北省教育厅", "https://jyt.hebei.gov.cn/", "https://jyt.hebei.gov.cn"),
    ("山西", "山西省教育厅", "https://jyt.shanxi.gov.cn/", "https://jyt.shanxi.gov.cn"),
    ("内蒙古", "内蒙古自治区教育厅", "https://jyt.nmg.gov.cn/", "https://jyt.nmg.gov.cn"),
    ("辽宁", "辽宁省教育厅", "https://jyt.ln.gov.cn/", "https://jyt.ln.gov.cn"),
    ("吉林", "吉林省教育厅", "https://jyt.jl.gov.cn/", "https://jyt.jl.gov.cn"),
    ("黑龙江", "黑龙江省教育厅", "https://jyt.hlj.gov.cn/", "https://jyt.hlj.gov.cn"),
    ("上海", "上海市教育委员会", "https://edu.sh.gov.cn/", "https://edu.sh.gov.cn"),
    ("江苏", "江苏省教育厅", "https://jyt.jiangsu.gov.cn/", "https://jyt.jiangsu.gov.cn"),
    ("浙江", "浙江省教育厅", "https://jyt.zj.gov.cn/", "https://jyt.zj.gov.cn"),
    ("安徽", "安徽省教育厅", "https://jyt.ah.gov.cn/", "https://jyt.ah.gov.cn"),
    ("福建", "福建省教育厅", "https://jyt.fujian.gov.cn/", "https://jyt.fujian.gov.cn"),
    ("江西", "江西省教育厅", "https://jyt.jiangxi.gov.cn/", "https://jyt.jiangxi.gov.cn"),
    ("山东", "山东省教育厅", "https://edu.shandong.gov.cn/", "https://edu.shandong.gov.cn"),
    ("河南", "河南省教育厅", "https://jyt.henan.gov.cn/", "https://jyt.henan.gov.cn"),
    ("湖北", "湖北省教育厅", "https://jyt.hubei.gov.cn/", "https://jyt.hubei.gov.cn"),
    ("湖南", "湖南省教育厅", "https://jyt.hunan.gov.cn/", "https://jyt.hunan.gov.cn"),
    ("广东", "广东省教育厅", "https://edu.gd.gov.cn/", "https://edu.gd.gov.cn"),
    ("广西", "广西壮族自治区教育厅", "https://jyt.gxzf.gov.cn/", "https://jyt.gxzf.gov.cn"),
    ("海南", "海南省教育厅", "https://edu.hainan.gov.cn/", "https://edu.hainan.gov.cn"),
    ("重庆", "重庆市教育委员会", "https://jw.cq.gov.cn/", "https://jw.cq.gov.cn"),
    ("四川", "四川省教育厅", "https://edu.sc.gov.cn/", "https://edu.sc.gov.cn"),
    ("贵州", "贵州省教育厅", "https://jyt.guizhou.gov.cn/", "https://jyt.guizhou.gov.cn"),
    ("云南", "云南省教育厅", "https://jyt.yn.gov.cn/", "https://jyt.yn.gov.cn"),
    ("西藏", "西藏自治区教育厅", "https://jyt.xizang.gov.cn/", "https://jyt.xizang.gov.cn"),
    ("陕西", "陕西省教育厅", "https://jyt.shaanxi.gov.cn/", "https://jyt.shaanxi.gov.cn"),
    ("甘肃", "甘肃省教育厅", "https://jyt.gansu.gov.cn/", "https://jyt.gansu.gov.cn"),
    # 青海首页的文章列表由脚本加载，直接用「通知公告」栏目
    ("青海", "青海省教育厅", "https://jyt.qinghai.gov.cn/gk/tzgg/", "https://jyt.qinghai.gov.cn"),
    ("宁夏", "宁夏回族自治区教育厅", "https://jyt.nx.gov.cn/", "https://jyt.nx.gov.cn"),
    ("新疆", "新疆维吾尔自治区教育厅", "https://jyt.xinjiang.gov.cn/", "https://jyt.xinjiang.gov.cn"),
]


def safe_get(url: str, **kwargs):
    """请求包装：超时重试一次；证书异常时降级 verify=False 重试一次。"""
    try:
        return requests.get(url, **kwargs)
    except requests.exceptions.ReadTimeout:
        timeout = kwargs.get("timeout", 10)
        retry_kwargs = dict(kwargs)
        retry_kwargs["timeout"] = max(timeout * 2, 20)
        print(f"  [WARN] 请求超时，重试: {url}")
        return requests.get(url, **retry_kwargs)
    except requests.exceptions.SSLError:
        retry_kwargs = dict(kwargs)
        retry_kwargs["verify"] = False
        retry_kwargs["timeout"] = max(kwargs.get("timeout", 10), 20)
        print(f"  [WARN] SSL 异常，降级校验重试: {url}")
        return requests.get(url, **retry_kwargs)

CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "content_filters.json"

DEFAULT_EARLY_CHILDHOOD_KEYWORDS = [
    "学前", "幼儿", "托育", "早教", "幼教", "儿童早期", "婴幼儿", "幼儿园", "保教",
    "early childhood", "preschool", "pre-school", "kindergarten",
    "nursery", "daycare", "child care", "ecec", "early years", "infant", "toddler",
]

DEFAULT_AI_KEYWORDS = [
    "AI", "人工智能", "智能化", "大模型", "生成式", "AIGC",
    "machine learning", "deep learning", "LLM", "GPT",
]

DEFAULT_EDUCATION_KEYWORDS = [
    "教育", "教学", "课堂", "课程", "学校", "教师", "学生", "教研", "育人",
    "education", "teaching", "learning", "curriculum", "school", "teacher", "student",
]

DEFAULT_POLICY_DOCUMENT_KEYWORDS = [
    "政策", "通知", "通告", "公告", "意见", "办法", "方案", "规划", "指南", "指引",
    "解读", "新闻", "动态", "简报", "白皮书", "报告", "行动计划", "实施方案",
    "policy", "guideline", "guidance", "framework", "notice", "announcement",
    "news", "press release", "brief", "white paper", "report", "action plan",
]

DEFAULT_FILTER_KEYWORDS = {
    "global": {
        "early_childhood_keywords": DEFAULT_EARLY_CHILDHOOD_KEYWORDS,
        "ai_keywords": DEFAULT_AI_KEYWORDS,
        "education_keywords": DEFAULT_EDUCATION_KEYWORDS,
        "policy_document_keywords": DEFAULT_POLICY_DOCUMENT_KEYWORDS,
    },
    "domestic": {
        "early_childhood_keywords": [],
        "ai_keywords": [],
        "education_keywords": [],
        "policy_document_keywords": [],
    },
    "international": {
        "early_childhood_keywords": [],
        "ai_keywords": [],
        "education_keywords": [],
        "policy_document_keywords": [],
    },
}


def build_keyword_pattern(keywords: list[str]) -> re.Pattern:
    """从关键词列表构造大小写不敏感正则。"""
    escaped = [re.escape(k.strip()) for k in keywords if isinstance(k, str) and k.strip()]
    if not escaped:
        return re.compile(r"$^")
    return re.compile("|".join(escaped), re.IGNORECASE)


def normalize_keyword_list(values) -> list[str]:
    if not isinstance(values, list):
        return []
    return [v.strip() for v in values if isinstance(v, str) and v.strip()]


def merge_keywords(base: list[str], extra: list[str]) -> list[str]:
    seen = set()
    merged: list[str] = []
    for item in base + extra:
        key = item.lower()
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
    return merged


def normalize_filter_config(data: dict) -> dict:
    """兼容两种格式：
    1) 扁平格式：early_childhood_keywords / ai_keywords / education_keywords
    2) 分区格式：global/domestic/international 下分别配置三类关键词
    """
    # 向后兼容旧版扁平配置
    if any(k in data for k in ("early_childhood_keywords", "ai_keywords", "education_keywords")):
        return {
            "global": {
                "early_childhood_keywords": normalize_keyword_list(
                    data.get("early_childhood_keywords", DEFAULT_EARLY_CHILDHOOD_KEYWORDS)
                ),
                "ai_keywords": normalize_keyword_list(data.get("ai_keywords", DEFAULT_AI_KEYWORDS)),
                "education_keywords": normalize_keyword_list(
                    data.get("education_keywords", DEFAULT_EDUCATION_KEYWORDS)
                ),
                "policy_document_keywords": DEFAULT_POLICY_DOCUMENT_KEYWORDS,
            },
            "domestic": {
                "early_childhood_keywords": [],
                "ai_keywords": [],
                "education_keywords": [],
                "policy_document_keywords": [],
            },
            "international": {
                "early_childhood_keywords": [],
                "ai_keywords": [],
                "education_keywords": [],
                "policy_document_keywords": [],
            },
        }

    normalized = {k: dict(v) for k, v in DEFAULT_FILTER_KEYWORDS.items()}
    for scope in ("global", "domestic", "international"):
        scope_data = data.get(scope, {}) if isinstance(data.get(scope), dict) else {}
        normalized[scope] = {
            "early_childhood_keywords": normalize_keyword_list(
                scope_data.get("early_childhood_keywords", normalized[scope]["early_childhood_keywords"])
            ),
            "ai_keywords": normalize_keyword_list(
                scope_data.get("ai_keywords", normalized[scope]["ai_keywords"])
            ),
            "education_keywords": normalize_keyword_list(
                scope_data.get("education_keywords", normalized[scope]["education_keywords"])
            ),
            "policy_document_keywords": normalize_keyword_list(
                scope_data.get("policy_document_keywords", normalized[scope]["policy_document_keywords"])
            ),
        }

    # global 为空时回退默认，避免规则失效
    if not normalized["global"]["early_childhood_keywords"]:
        normalized["global"]["early_childhood_keywords"] = DEFAULT_EARLY_CHILDHOOD_KEYWORDS
    if not normalized["global"]["ai_keywords"]:
        normalized["global"]["ai_keywords"] = DEFAULT_AI_KEYWORDS
    if not normalized["global"]["education_keywords"]:
        normalized["global"]["education_keywords"] = DEFAULT_EDUCATION_KEYWORDS
    if not normalized["global"]["policy_document_keywords"]:
        normalized["global"]["policy_document_keywords"] = DEFAULT_POLICY_DOCUMENT_KEYWORDS

    return normalized


def load_filter_keywords() -> dict:
    """从 config/content_filters.json 读取关键词；缺失时使用默认值。"""
    if not CONFIG_PATH.exists():
        print(f"[WARN] 未找到关键词配置文件，使用默认关键词: {CONFIG_PATH}")
        return DEFAULT_FILTER_KEYWORDS

    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        normalized = normalize_filter_config(data if isinstance(data, dict) else {})
        print(f"[OK] 已加载关键词配置: {CONFIG_PATH}")
        return normalized
    except Exception as e:
        print(f"[WARN] 关键词配置读取失败，使用默认关键词: {e}")
        return DEFAULT_FILTER_KEYWORDS


def build_region_patterns(config: dict) -> dict:
    patterns = {}
    global_cfg = config.get("global", {})
    for scope in ("global", "domestic", "international"):
        scope_cfg = config.get(scope, {})
        early = merge_keywords(
            normalize_keyword_list(global_cfg.get("early_childhood_keywords", [])),
            normalize_keyword_list(scope_cfg.get("early_childhood_keywords", [])),
        )
        ai = merge_keywords(
            normalize_keyword_list(global_cfg.get("ai_keywords", [])),
            normalize_keyword_list(scope_cfg.get("ai_keywords", [])),
        )
        education = merge_keywords(
            normalize_keyword_list(global_cfg.get("education_keywords", [])),
            normalize_keyword_list(scope_cfg.get("education_keywords", [])),
        )
        policy_document = merge_keywords(
            normalize_keyword_list(global_cfg.get("policy_document_keywords", [])),
            normalize_keyword_list(scope_cfg.get("policy_document_keywords", [])),
        )
        patterns[scope] = {
            "early": build_keyword_pattern(early),
            "ai": build_keyword_pattern(ai),
            "education": build_keyword_pattern(education),
            "policy_document": build_keyword_pattern(policy_document),
        }
    return patterns


FILTER_KEYWORDS = load_filter_keywords()
REGION_PATTERNS = build_region_patterns(FILTER_KEYWORDS)


STRATEGIC_EDUCATION_POLICY_TITLES = [
    "教育强国建设规划纲要",
    "教育强国建设三年行动计划",
]

# 战略例外只收文件本身，不收「召开…座谈会/调度会」这类会议新闻
MEETING_NEWS_RE = re.compile(r"召开|座谈会|调度会|推进会|工作会议|会议|培训班|调研")
# 标题含「婴幼儿」「幼儿园」但属于食品药品监管的文件，与学前教育无关
POLICY_EXCLUDE_RE = re.compile(r"配方食品|配方乳粉|乳粉|食品原料|食品安全国家标准|特殊医学用途|医疗器械|药品")


def should_keep_target_content(article: dict) -> bool:
    """统一保留规则：
    - policy: 学前相关 AND 政策文件特征（通知/办法/指南/法规等）
    - policy 战略例外: 明确纳入教育强国纲要/行动计划等上位教育政策
    - research_practice: 学前相关 OR (AI+教育)
    """
    region = article.get("region") if article.get("region") in {"domestic", "international"} else "global"
    module = article.get("module")
    patterns = REGION_PATTERNS.get(region, REGION_PATTERNS["global"])
    text = " ".join([
        article.get("title_original") or "",
        article.get("title_zh") or "",
        article.get("abstract_original") or "",
        article.get("abstract_zh") or "",
    ])
    if module == "policy":
        title_text = " ".join([article.get("title_original") or "", article.get("title_zh") or ""])
        if POLICY_EXCLUDE_RE.search(title_text):
            return False
        if region == "domestic" and any(t in title_text for t in STRATEGIC_EDUCATION_POLICY_TITLES):
            # 只看标题：正文/摘要里引用纲要的普通文件不能借此入库
            return not MEETING_NEWS_RE.search(title_text) and bool(patterns["policy_document"].search(title_text))
        return bool(patterns["early"].search(text) and patterns["policy_document"].search(text))
    if patterns["early"].search(text):
        return True
    return bool(patterns["ai"].search(text) and patterns["education"].search(text))


def extract_brookings_listing_abstract(card) -> str | None:
    """Return only an explicit summary, never list-card bylines or dates."""
    summary = card.select_one(".summary, .excerpt, .description")
    if not summary:
        return None
    text = summary.get_text(" ", strip=True)
    return text or None




# ---------------------------------------------------------------------------
# 抓取参数
# ---------------------------------------------------------------------------

# 政策回溯到学前教育法立法前后；实践类与期刊归档保持一致。
POLICY_SINCE = "2024-01-01"
PRACTICE_SINCE = "2025-01-01"
# 与每周「旧文献放流」（cleanup_articles.yml → prune_expired_non_policy_articles）用同一保留期：
# 超过保留期的未收藏实践类文献会被删除，抓取时就不再收，免得周一删、周二又抓回来。
# 政策文件永久保留（放流跳过 module='policy'），所以政策只按 POLICY_SINCE 起算。
RETENTION_DAYS = int(os.environ.get("ARTICLE_RETENTION_DAYS", "365"))
# 发布早于此天数的条目视为补录，不算作「本周新增」，避免把旧文件推进周报。
BACKLOG_AFTER_DAYS = 14
DETAIL_SLEEP_SECONDS = 0.4

GOV_LIBRARY_API = "https://sousuo.www.gov.cn/search-gov/data"
GOV_LIBRARY_KEYWORDS = ["学前教育", "幼儿园", "托育", "婴幼儿", "学前儿童"]
GOV_LIBRARY_CATEGORIES = {"gongwen": "国务院文件", "bumenfile": "国务院部门文件"}

MOE_LIST_PAGES = [
    "http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/",     # 公告
    "http://www.moe.gov.cn/jyb_xxgk/s5743/s5745/",     # 公示
    "http://www.moe.gov.cn/jyb_xwfb/gzdt_gzdt/s5987/",  # 新闻通稿
]

CITY_EDUCATION_SOURCES = [
    ("深圳市教育局", "https://www.szedu.net/xxgk/zxxxgk/"),
    ("杭州市教育局", "https://edu.hangzhou.gov.cn/"),  # 旧栏目 col1229284 已 404，首页列有最新文件
    ("广州市教育局", "https://www.gzedu.gov.cn/xxgk/zxxxgk/"),
    ("成都市教育局", "https://edu.chengdu.gov.cn/cdjyxxgk/c131823/list.shtml"),
    ("苏州市教育局", "https://jyj.suzhou.gov.cn/szsjyj/xxgk/list.shtml"),
]

# 链接所在域名 → 真正的发布单位。省厅首页常转载教育部、政府网文件，
# 按链接域名归属，避免把教育部文件记成某省教育厅发布。
HOST_SOURCE_NAMES = {
    "www.moe.gov.cn": "教育部",
    "moe.gov.cn": "教育部",
    "www.gov.cn": "中国政府网",
}
for _region, _name, _url, _base in PROVINCIAL_EDUCATION_SOURCES:
    HOST_SOURCE_NAMES[urlparse(_base).netloc] = _name

# Harvard Center on the Developing Child 的资源类型：只要文献类，
# 播客、视频、网课、信息图、演示文稿不算文献。
HARVARD_LITERATURE_TYPES = {
    "articles", "briefs", "inbriefs", "policy-insights", "report", "working-paper",
}

BROOKINGS_SKIP_PATH_PREFIXES = ("/events/", "/people/", "/podcast-episode/", "/videos/")


# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------

def decoded_soup(resp) -> BeautifulSoup:
    """按页面自己的 charset 解码；国内站点不少是 GBK 且响应头不写 charset。"""
    return BeautifulSoup(resp.content, "html.parser")


def norm_title_key(title: str | None) -> str:
    return re.sub(r"[\s《》“”\"'（）()、，,：:·—\-<>/]|&[a-z]+;", "", html.unescape(title or "")).lower()


def strip_tags(text: str | None) -> str:
    return clean_text(BeautifulSoup(html.unescape(text or ""), "html.parser").get_text(" ", strip=True))


def source_for_url(url: str, listing_source: str) -> str:
    host = urlparse(url).netloc.lower()
    return HOST_SOURCE_NAMES.get(host, listing_source)


def is_followable_domestic_link(url: str, listing_url: str) -> bool:
    """只跟进本站或其他政务站（.gov.cn）的文章链接。"""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        return False
    host = parsed.netloc.lower()
    if host == urlparse(listing_url).netloc.lower() or host.endswith(".gov.cn") or host == "gov.cn":
        path = parsed.path.lower()
        return not (path in {"", "/"} or path.endswith(("/", "/index.html", "/index.shtml", ".pdf", ".doc", ".docx")))
    return False


def make_article(**fields) -> dict:
    article = {
        "title_original": clean_text(fields.pop("title")),
        "source_name": fields.pop("source_name"),
        "source_url": fields.pop("source_url"),
        "module": fields.pop("module"),
        "region": fields.pop("region"),
        "published_at": fields.pop("published_at", None),
        "abstract_original": fields.pop("abstract", None) or None,
        "authors": fields.pop("authors", None) or [],
    }
    if article["region"] == "domestic":
        article["title_zh"] = article["title_original"]
        article["abstract_zh"] = article["abstract_original"]
        article["is_translated"] = True
    else:
        article["is_translated"] = False
    # 仅内部使用的标记，写库前去掉
    article["_doc_number"] = fields.pop("doc_number", None)
    article["_trusted_scope"] = fields.pop("trusted_scope", False)
    article["_filter_after_detail"] = fields.pop("filter_after_detail", False)
    return article


def with_doc_number(abstract: str | None, doc_number: str | None) -> str | None:
    if not doc_number:
        return abstract
    if abstract and doc_number in abstract[:40]:
        return abstract
    return f"文号：{doc_number}。" + (abstract or "")


# ---------------------------------------------------------------------------
# 各来源候选
# ---------------------------------------------------------------------------

def scrape_gov_policy_library() -> list[dict]:
    """中国政府网政策文件库：国务院文件 + 国务院部门文件，带文号、发文机关、发布日期。"""
    articles: list[dict] = []
    for keyword in GOV_LIBRARY_KEYWORDS:
        params = {
            "t": "zhengcelibrary", "q": keyword, "timetype": "timeqb", "sort": "pubtime",
            "sortType": 1, "searchfield": "title", "p": 1, "n": 50, "type": "gwyzcwjk",
        }
        resp = safe_get(GOV_LIBRARY_API, params=params, headers=HEADERS, timeout=15)
        resp.raise_for_status()
        cat_map = (resp.json().get("searchVO") or {}).get("catMap") or {}
        for cat, cat_label in GOV_LIBRARY_CATEGORIES.items():
            for item in (cat_map.get(cat) or {}).get("listVO") or []:
                url = item.get("url") or ""
                if not url.startswith("http"):
                    continue
                orgs = [o for o in re.split(r"\s+", (item.get("puborg") or "").strip()) if o]
                pub_ms = item.get("pubtime")
                published = (
                    datetime.fromtimestamp(pub_ms / 1000, tz=timezone(timedelta(hours=8))).date().isoformat()
                    if isinstance(pub_ms, (int, float)) and pub_ms > 0
                    else normalize_date(item.get("pubtimeStr"))
                )
                articles.append(make_article(
                    title=strip_tags(item.get("title")),
                    source_name="中国政府网",
                    source_url=url,
                    module="policy", region="domestic",
                    published_at=published,
                    authors=orgs or [cat_label],
                    doc_number=(item.get("pcode") or "").strip() or None,
                ))
    return articles


def scrape_moe() -> list[dict]:
    """教育部公告、公示、新闻通稿列表（列表在 ul#list，链接为相对路径）。"""
    articles = []
    for list_url in MOE_LIST_PAGES:
        resp = safe_get(list_url, headers=HEADERS, timeout=15)
        resp.raise_for_status()
        soup = decoded_soup(resp)
        for li in soup.select("ul#list li"):
            a = li.find("a", href=True)
            if not a:
                continue
            url = urljoin(list_url, a["href"])
            span = li.find("span")
            articles.append(make_article(
                title=a.get("title") or a.get_text(strip=True),
                source_name=source_for_url(url, "教育部"),
                source_url=url,
                module="policy", region="domestic",
                published_at=normalize_date(span.get_text(strip=True) if span else None),
            ))
    return articles


def scrape_link_listing(name: str, list_url: str) -> list[dict]:
    """省级/城市教育主管部门首页或栏目页：收集文章链接，再由关键词规则筛选。"""
    articles = []
    resp = safe_get(list_url, headers=HEADERS, timeout=10)
    resp.raise_for_status()
    soup = decoded_soup(resp)
    seen = set()
    for a in soup.select("a[href]"):
        title = clean_text(a.get("title") or a.get_text(" ", strip=True))
        if len(title) < 8:
            continue
        url = urljoin(resp.url, a["href"].strip())
        if url in seen or not is_followable_domestic_link(url, resp.url):
            continue
        seen.add(url)
        line_text = a.parent.get_text(" ", strip=True) if a.parent else title
        articles.append(make_article(
            title=title,
            source_name=source_for_url(url, name),
            source_url=url,
            module="policy", region="domestic",
            published_at=normalize_date(line_text),
        ))
    return articles[:300]


def scrape_city(name: str, list_url: str, base_url: str | None = None):
    """兼容旧调用。"""
    return scrape_link_listing(name, list_url)


def scrape_brookings() -> list[dict]:
    """Brookings：全站最新文章接口（带日期）按标题筛 + 学前专题页精选卡片（打开详情后再筛）。"""
    articles = []
    resp = safe_get(
        "https://www.brookings.edu/wp-json/wp/v2/article",
        params={"per_page": 100, "_fields": "date_gmt,link,title"},
        headers=HEADERS, timeout=20,
    )
    resp.raise_for_status()
    for post in resp.json():
        url = post.get("link") or ""
        if urlparse(url).path.startswith(BROOKINGS_SKIP_PATH_PREFIXES):
            continue
        articles.append(make_article(
            title=strip_tags((post.get("title") or {}).get("rendered")),
            source_name="Brookings Institution", source_url=url,
            module="research_practice", region="international",
            published_at=normalize_date(post.get("date_gmt")),
        ))

    topic = safe_get("https://www.brookings.edu/topics/early-childhood-education/", headers=HEADERS, timeout=20)
    topic.raise_for_status()
    for card in decoded_soup(topic).select("article.article"):
        link = card.select_one("a.overlay-link[href], a[href]")
        title_el = card.select_one(".article-title") or link
        if not link or not title_el:
            continue
        url = urljoin("https://www.brookings.edu", link["href"])
        if urlparse(url).path.startswith(BROOKINGS_SKIP_PATH_PREFIXES):
            continue
        date_el = card.select_one(".date, time")
        articles.append(make_article(
            title=title_el.get_text(" ", strip=True),
            source_name="Brookings Institution", source_url=url,
            module="research_practice", region="international",
            published_at=parse_english_date(date_el.get_text(strip=True)) if date_el else None,
            abstract=extract_brookings_listing_abstract(card),
            filter_after_detail=True,
        ))
    return articles


def scrape_harvard() -> list[dict]:
    """Harvard Center on the Developing Child：资源库接口，只取文献类资源。整站即学前主题。"""
    base = "https://developingchild.harvard.edu/wp-json/wp/v2"
    types = safe_get(f"{base}/resource_type", params={"per_page": 100, "_fields": "id,slug"}, headers=HEADERS, timeout=20)
    types.raise_for_status()
    type_ids = [str(t["id"]) for t in types.json() if t.get("slug") in HARVARD_LITERATURE_TYPES]
    resp = safe_get(
        f"{base}/resource",
        params={"per_page": 50, "resource_type": ",".join(type_ids),
                "_fields": "date_gmt,link,title,excerpt"},
        headers=HEADERS, timeout=20,
    )
    resp.raise_for_status()
    return [
        make_article(
            title=strip_tags((post.get("title") or {}).get("rendered")),
            source_name="Harvard Center on the Developing Child",
            source_url=post.get("link"),
            module="research_practice", region="international",
            published_at=normalize_date(post.get("date_gmt")),
            abstract=strip_tags((post.get("excerpt") or {}).get("rendered")) or None,
            trusted_scope=True,
        )
        for post in resp.json() if post.get("link")
    ]


def scrape_omep() -> list[dict]:
    """世界学前教育组织新版官网的英文新闻与博客。"""
    base = "https://www.omepworld.org"
    headers = {"User-Agent": "ECE-Info/1.0 (+https://ecepaper.siyan.me)"}
    listing_dates: dict[str, dict[str, str]] = {}
    for section in ("news", "blog"):
        try:
            listing = safe_get(f"{base}/{section}.html", headers=headers, timeout=20)
            listing.raise_for_status()
        except requests.RequestException as exc:
            print(f"  [WARN] OMEP 栏目不可用: {section} ({type(exc).__name__})")
            continue
        soup = BeautifulSoup(listing.content, "html.parser")
        for link in soup.find_all("a", href=True):
            target = urlparse(urljoin(listing.url, link["href"]))
            if target.hostname not in {"www.omepworld.org", "omepworld.org"}:
                continue
            if not re.fullmatch(rf"/{section}_posts?_[\w-]+\.html", target.path, re.I):
                continue
            if re.search(r"_(?:fr|es)\.html$", target.path, re.I):
                continue
            dates = listing_dates.setdefault(base + target.path, {})
            card = link.find_parent(class_="card")
            if card:
                heading = card.select_one(".card-title")
                stamp = card.select_one("small")
                date = parse_english_date(stamp.get_text(" ", strip=True)) if stamp else None
                if heading and date:
                    dates[norm_title_key(heading.get_text(" ", strip=True))] = date

    articles = []
    for url, dates in listing_dates.items():
        try:
            response = safe_get(url, headers=headers, timeout=15)
            response.raise_for_status()
        except requests.RequestException as exc:
            print(f"  [WARN] OMEP 详情不可用: {url} ({type(exc).__name__})")
            continue
        soup = BeautifulSoup(response.content, "html.parser")
        heading = soup.select_one("main h1, article h1")
        if not heading:
            continue
        title = clean_text(heading.get_text(" ", strip=True))
        detail = extract_detail(response.content, response.url, title)
        article = make_article(
            title=title, source_name="OMEP", source_url=url,
            module="research_practice", region="international",
            published_at=detail["published_at"] or dates.get(norm_title_key(title)),
            abstract=detail["abstract"], trusted_scope=True,
        )
        article["_detail"] = {"status": response.status_code, **detail}
        articles.append(article)
    return articles


# ---------------------------------------------------------------------------
# 筛选、补全、写库
# ---------------------------------------------------------------------------

class ExistingIndex:
    """库里已有的链接与标题，用来跳过重复和跨站转载。"""

    def __init__(self, urls: set[str] | None = None, titles: set[str] | None = None):
        self.urls = urls or set()
        self.titles = titles or set()

    @classmethod
    def load(cls) -> "ExistingIndex":
        urls, titles = set(), set()
        offset = 0
        while True:
            rows = (
                get_supabase().table("articles").select("source_url,title_original")
                .in_("module", ["policy", "research_practice"])
                .range(offset, offset + 999).execute().data or []
            )
            for row in rows:
                urls.add(row["source_url"])
                titles.add(norm_title_key(row.get("title_original")))
            if len(rows) < 1000:
                break
            offset += 1000
        return cls(urls, titles)

    def has(self, article: dict) -> bool:
        return article["source_url"] in self.urls or norm_title_key(article["title_original"]) in self.titles

    def add(self, article: dict) -> None:
        self.urls.add(article["source_url"])
        self.titles.add(norm_title_key(article["title_original"]))


def passes_topic_filter(article: dict) -> bool:
    if article.get("_trusted_scope"):
        return True
    return should_keep_target_content(article)


def window_start(module: str, today=None) -> str:
    """收录起点：固定起始日与保留期下限中较晚的那个。"""
    today = today or datetime.now(timezone(timedelta(hours=8))).date()
    if module == "policy":
        return POLICY_SINCE
    retention_floor = (today - timedelta(days=RETENTION_DAYS)).isoformat()
    return max(PRACTICE_SINCE, retention_floor)


def within_window(article: dict, today=None) -> bool:
    published = article.get("published_at")
    return not published or published[:10] >= window_start(article["module"], today)


def fetch_detail(url: str, title: str) -> dict:
    """返回 extract_detail 结果，外加 status（HTTP 状态码）与 final_url。"""
    resp = safe_get(url, headers=HEADERS, timeout=15)
    info = {"status": resp.status_code, "final_url": resp.url}
    if resp.status_code >= 400:
        return info
    info.update(extract_detail(resp.content, resp.url, title))
    return info


def enrich_article(article: dict, detail: dict) -> dict:
    if not article.get("published_at") and detail.get("published_at"):
        article["published_at"] = detail["published_at"]
    doc_number = article.get("_doc_number") or detail.get("doc_number")
    abstract = article.get("abstract_original")
    if not abstract or looks_like_byline(abstract):
        abstract = detail.get("abstract")
    if article["region"] == "domestic":
        abstract = with_doc_number(abstract, doc_number)
        article["abstract_zh"] = abstract
    article["abstract_original"] = abstract or None
    return article


def to_row(article: dict, now: datetime) -> dict:
    row = {k: v for k, v in article.items() if not k.startswith("_")}
    # 批量写入时各行字段必须一致：缺 fetched_at 的行会被写成 NULL（不会用默认值），
    # 这样的条目进不了任何一期周报，所以总是显式给出。
    row["fetched_at"] = now.isoformat()
    published = row.get("published_at")
    if published:
        try:
            age = now.date() - datetime.fromisoformat(published[:10]).date()
        except ValueError:
            age = timedelta(0)
        if age > timedelta(days=BACKLOG_AFTER_DAYS):
            # 补录的旧文件：入库时间记为发布当天，避免挤进本周周报
            row["fetched_at"] = f"{published[:10]}T12:00:00+08:00"
    return row


def process_source(name: str, candidates: list[dict], existing: ExistingIndex, dry_run: bool) -> dict:
    report = {"source": name, "candidates": len(candidates), "relevant": 0, "new": 0,
              "saved": 0, "dead_links": [], "items": [], "error": None}
    seen_urls = set()
    queue = []
    for article in candidates:
        url = article.get("source_url")
        if not url or url in seen_urls or not article.get("title_original"):
            continue
        seen_urls.add(url)
        if not within_window(article):
            continue
        if not article.get("_filter_after_detail") and not passes_topic_filter(article):
            continue
        report["relevant"] += 1
        if existing.has(article):
            continue
        queue.append(article)

    now = datetime.now(timezone(timedelta(hours=8)))
    rows = []
    for article in queue:
        try:
            detail = article.get("_detail") or fetch_detail(article["source_url"], article["title_original"])
        except Exception as e:
            detail = {"status": None, "error": type(e).__name__}
        time.sleep(DETAIL_SLEEP_SECONDS)
        status = detail.get("status")
        if status and status >= 400:
            report["dead_links"].append(article["source_url"])
            continue
        enrich_article(article, detail)
        if article.get("_filter_after_detail") and not passes_topic_filter(article):
            report["relevant"] -= 1
            continue
        if not within_window(article):
            continue
        if existing.has(article):
            continue  # 同一批里先到的来源已收录同名文件
        existing.add(article)
        rows.append(to_row(article, now))
        report["items"].append({
            "title": article["title_original"], "source_name": article["source_name"],
            "published_at": article.get("published_at"), "url": article["source_url"],
            "abstract": (article.get("abstract_original") or "")[:160] or None,
            "authors": article.get("authors"),
        })
    report["new"] = len(rows)
    if rows and not dry_run:
        try:
            upsert_with_retry(rows)
            report["saved"] = len(rows)
        except Exception as e:
            report["error"] = f"写库失败 {type(e).__name__}: {str(e)[:100]}"
    return report


def upsert_with_retry(rows: list[dict], attempts: int = 3) -> None:
    """抓详情页耗时较长，数据库连接可能已被服务端关闭；断线重试，必要时重建客户端。"""
    global supabase
    for attempt in range(1, attempts + 1):
        try:
            get_supabase().table("articles").upsert(rows, on_conflict="source_url", ignore_duplicates=True).execute()
            return
        except Exception as e:
            if attempt == attempts:
                raise
            print(f"  [WARN] 写库失败（{type(e).__name__}），第 {attempt} 次重试")
            supabase = None
            time.sleep(2 * attempt)


def local_site_sources():
    """省级与城市教育主管部门：不少站点拒绝境外 IP，需在国内电脑上抓。"""
    sources = []
    for _region, name, url, _base in PROVINCIAL_EDUCATION_SOURCES:
        sources.append((name, lambda name=name, url=url: scrape_link_listing(name, url)))
    for name, url in CITY_EDUCATION_SOURCES:
        sources.append((name, lambda name=name, url=url: scrape_link_listing(name, url)))
    return sources


SCOPES = ("all", "international", "domestic")


def collect_sources(scope: str = "all"):
    """(来源名, 取候选的函数)；按权威程度排序，先到者在同名去重时胜出。

    international：国外研究/实践机构，每日自动抓。
    domestic：政府网、教育部、省市教育部门。政策很久才更新一次，由用户按需在国内电脑上手动抓。
    """
    if scope not in SCOPES:
        raise ValueError(f"scope 只能是 {SCOPES}")
    domestic = [
        ("中国政府网政策文件库", scrape_gov_policy_library),
        ("教育部", scrape_moe),
    ] + local_site_sources()
    international = [
        ("Brookings Institution", scrape_brookings),
        ("Harvard Center on the Developing Child", scrape_harvard),
        ("OMEP", scrape_omep),
    ]
    if scope == "domestic":
        return domestic
    if scope == "international":
        return international
    return domestic + international


def local_site_names() -> set[str]:
    return {name for name, _fetch in local_site_sources()}


def print_report(reports: list[dict], dry_run: bool) -> None:
    in_actions = os.environ.get("GITHUB_ACTIONS") == "true"
    # 省市教育部门在 GitHub 服务器（境外）上连不上是常态，需在国内电脑上按需手动抓；
    # 这类失败合成一条 notice，warning 只留给国家级/国际来源，真正的故障才不会被淹没。
    local_names = local_site_names() if in_actions else set()
    expected_failures = []
    print("\n=== 来源健康报告 ===")
    print(f"{'来源':<28}{'候选':>6}{'相关':>6}{'新增':>6}{'死链':>6}  状态")
    for r in reports:
        if r["error"]:
            status = f"失败：{r['error']}"
        elif r["candidates"] == 0:
            status = "0 条候选，页面可能改版"
        else:
            status = "正常"
        print(f"{r['source']:<28}{r['candidates']:>6}{r['relevant']:>6}{r['new']:>6}{len(r['dead_links']):>6}  {status}")
        if in_actions and r["error"] and r["source"] in local_names:
            expected_failures.append(r["source"])
        elif in_actions and (r["error"] or r["candidates"] == 0):
            print(f"::warning title=网站来源异常::{r['source']}：{status}")
    if expected_failures:
        print(f"::notice title=境外不可达的省市来源::{len(expected_failures)} 个需在本机手动抓："
              + "、".join(expected_failures))
    total_new = sum(r["new"] for r in reports)
    reachable = sum(1 for r in reports if not r["error"] and r["candidates"])
    print(f"\n可用来源 {reachable}/{len(reports)}；新增 {total_new} 条" + ("（演练，未写库）" if dry_run else ""))
    for r in reports:
        for item in r["items"]:
            print(f"  + [{r['source']}] {item['published_at'] or '无日期'} {item['title'][:60]}")
            print(f"      摘要：{(item['abstract'] or '（无）')[:90]}")


def load_website_rows(columns: str) -> list[dict]:
    """库里所有网站来源条目（政策/实践、无 DOI），分页取全。"""
    rows, offset = [], 0
    while True:
        batch = (
            get_supabase().table("articles")
            .select(columns)
            .in_("module", ["policy", "research_practice"]).is_("doi", "null")
            .range(offset, offset + 999).execute().data or []
        )
        rows += batch
        if len(batch) < 1000:
            return rows
        offset += 1000


def enrich_existing(dry_run: bool) -> None:
    """给库里网站来源（无 DOI）的旧条目补日期和摘要，替换误存的作者名摘要。只补不删。"""
    rows = load_website_rows(
        "id,title_original,abstract_original,abstract_zh,source_name,source_url,region,published_at,doi")
    def misattributed(r):
        return r["region"] == "domestic" and source_for_url(r["source_url"], r["source_name"]) != r["source_name"]

    todo = [r for r in rows if not r.get("published_at") or not r.get("abstract_original")
            or looks_like_byline(r.get("abstract_original")) or misattributed(r)]
    print(f"网站来源 {len(rows)} 条，需补全 {len(todo)} 条")
    updated, dead = 0, []
    for row in todo:
        try:
            detail = fetch_detail(row["source_url"], row["title_original"])
        except Exception as e:
            print(f"  [ERR] {row['title_original'][:40]}：{type(e).__name__}")
            continue
        time.sleep(DETAIL_SLEEP_SECONDS)
        if (detail.get("status") or 0) >= 400:
            dead.append(row["source_url"])
            continue
        patch = {}
        if misattributed(row):
            patch["source_name"] = source_for_url(row["source_url"], row["source_name"])
        if not row.get("published_at") and detail.get("published_at"):
            patch["published_at"] = detail["published_at"]
        old = row.get("abstract_original")
        new_abstract = detail.get("abstract")
        if row["region"] == "domestic":
            new_abstract = with_doc_number(new_abstract, detail.get("doc_number"))
        if new_abstract and (not old or looks_like_byline(old)):
            patch["abstract_original"] = new_abstract
            # 国内条目原文即中文；国际条目清空旧译文，由翻译任务重译
            patch["abstract_zh"] = new_abstract if row["region"] == "domestic" else None
        if not patch:
            continue
        print(f"  {'[演练] ' if dry_run else ''}补全 {row['title_original'][:50]}：{', '.join(patch)}")
        for key in ("source_name", "published_at", "abstract_original"):
            if key in patch:
                print(f"      {key} = {str(patch[key])[:100]}")
        if not dry_run:
            for attempt in range(3):
                try:
                    get_supabase().table("articles").update(patch).eq("id", row["id"]).execute()
                    break
                except Exception:
                    if attempt == 2:
                        raise
                    globals()["supabase"] = None
                    time.sleep(2)
        updated += 1
    print(f"补全 {updated} 条；死链 {len(dead)} 条（未删除，需人工确认）")
    for url in dead:
        print(f"  死链：{url}")


# 只有服务器明确说「没有这个页面」才算死链；403/412/超时/证书错误多半是对方拦境外或反爬，
# 换个网络就能打开，绝不能当死链删。很多政务站把失效页面跳转到 404/error 页并返回 200，也算死链。
DEAD_STATUSES = {404, 410}
ERROR_PAGE_PATH = re.compile(r"/(404|error|notfound|not-found)(\.s?html?)?/?$", re.I)
CLEANUP_SQL_PATH = Path(__file__).resolve().parent.parent / "supabase" / "migrations" / "20261202090000_clean_website_entries.sql"


def link_state(url: str) -> str:
    """'dead'、'ok' 或 'unknown'（网络错误、被拦截等，不下结论）。"""
    try:
        resp = safe_get(url, headers=HEADERS, timeout=15, allow_redirects=True)
    except Exception:
        return "unknown"
    if resp.status_code in DEAD_STATUSES:
        return "dead"
    if resp.status_code < 400:
        final_path = urlparse(resp.url).path
        if ERROR_PAGE_PATH.search(final_path) and not ERROR_PAGE_PATH.search(urlparse(url).path):
            return "dead"
        return "ok"
    return "unknown"


def confirmed_dead(url: str, attempts: int = 2, pause: float = 3.0) -> bool:
    """连续 attempts 次都判定为死链才算，避免对方临时故障误删。"""
    for attempt in range(attempts):
        if link_state(url) != "dead":
            return False
        if attempt + 1 < attempts:
            time.sleep(pause)
    return True


def dead_links_sql(dead_rows: list[dict], cleanup_sql: str = "") -> str:
    """给 Supabase SQL Editor 用的一整段 SQL：纯 ASCII，先跑数据清理迁移，再按 id 删死链
    （限定只删网站来源）。编辑器只显示最后一条查询的结果，所以所有检查合成最后一条 select，应全是 0。"""
    body, checks = "", []
    if cleanup_sql:
        body, check = cleanup_sql.split("\ncommit;\n", 1)
        body += "\ncommit;\n"
        checks.append(check.strip().removeprefix("select").strip().rstrip(";"))
    if dead_rows:
        ids = ", ".join(f"'{row['id']}'::uuid" for row in dead_rows)
        body += (
            "\n-- Delete website entries whose pages are gone (404/410 or redirected to an error page,\n"
            "-- confirmed twice from a mainland China network). Bookmarks of these rows cascade away.\n"
            "begin;\n"
            "delete from public.articles\n"
            "where doi is null and module in ('policy', 'research_practice')\n"
            f"  and id in ({ids});\n"
            "commit;\n"
        )
        checks.append(f"(select count(*) from public.articles where id in ({ids})) as dead_links_left")
    if not checks:
        return body
    return body + "\nselect\n    " + ",\n    ".join(checks) + ";\n"


def find_dead_links(output: str | None) -> list[dict]:
    """在国内网络上检查库里所有网站来源链接，输出一份可直接粘进 SQL Editor 的清理 SQL。"""
    rows = load_website_rows("id,title_original,source_name,source_url,module")
    print(f"检查 {len(rows)} 条网站来源链接（只有 404/410 或跳到错误页、且连续两次如此才算死链）")
    dead = []
    for i, row in enumerate(rows, 1):
        if confirmed_dead(row["source_url"]):
            dead.append(row)
            print(f"  死链 [{row['source_name']}] {row['title_original'][:40]}\n      {row['source_url']}")
        if i % 50 == 0:
            print(f"  …已查 {i}/{len(rows)}")
        time.sleep(DETAIL_SLEEP_SECONDS)
    print(f"死链 {len(dead)} 条")
    cleanup = CLEANUP_SQL_PATH.read_text(encoding="utf-8") if CLEANUP_SQL_PATH.exists() else ""
    sql = dead_links_sql(dead, cleanup)
    if output:
        Path(output).write_text(sql, encoding="utf-8")
        print(f"\n清理 SQL 已写入 {output}，整段粘到 Supabase SQL Editor 运行；最后的检查结果应全是 0。")
    else:
        print("\n" + sql)
    return dead


def ensure_articles_table() -> bool:
    """检查 Supabase 是否存在 public.articles，避免运行时直接崩溃。"""
    try:
        get_supabase().table("articles").select("id").limit(1).execute()
        return True
    except Exception as e:
        msg = str(e)
        if "PGRST205" in msg or "public.articles" in msg:
            print("[ERR] Supabase 中不存在 public.articles 表。")
            print("[ERR] 请在 Supabase SQL Editor 执行 scripts/init_db.sql 后重试。")
            return False
        raise


def run(dry_run: bool = False, report_path: str | None = None, only: str | None = None,
        scope: str = "all") -> list[dict]:
    has_db = bool(os.environ.get("SUPABASE_URL") and os.environ.get("SUPABASE_KEY"))
    if has_db and not ensure_articles_table():
        return []
    if not has_db and not dry_run:
        print("[ERR] 缺少 SUPABASE_URL / SUPABASE_KEY")
        return []
    existing = ExistingIndex.load() if has_db else ExistingIndex()

    reports = []
    for name, fetch in collect_sources(scope):
        if only and only not in name:
            continue
        print(f"  {name}...")
        try:
            candidates = fetch()
        except Exception as e:
            reason = f"{type(e).__name__}: {str(e)[:120]}"
            print(f"  [ERR] {name}: {reason}")
            reports.append({"source": name, "candidates": 0, "relevant": 0, "new": 0, "saved": 0,
                            "dead_links": [], "items": [], "error": reason})
            continue
        report = process_source(name, candidates, existing, dry_run)
        print(f"  [OK] 候选 {report['candidates']}，相关 {report['relevant']}，新增 {report['new']}"
              + (f"，死链 {len(report['dead_links'])}" if report["dead_links"] else ""))
        reports.append(report)
        time.sleep(0.5)

    print_report(reports, dry_run)
    if report_path:
        Path(report_path).write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n报告已写入 {report_path}")
    return reports


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="政策与实践网站抓取")
    parser.add_argument("--dry-run", action="store_true", help="只抓取和打印，不写库")
    parser.add_argument("--report", help="把各来源结果写成 JSON")
    parser.add_argument("--only", help="只跑名称包含该文字的来源")
    parser.add_argument("--scope", choices=SCOPES, default="all",
                        help="international=国外机构（每日自动）；domestic=政府网/教育部/省市（按需手动，需国内网络）")
    parser.add_argument("--enrich-existing", action="store_true", help="补全库里缺日期/摘要的旧条目")
    parser.add_argument("--find-dead-links", metavar="SQL_FILE", nargs="?", const="",
                        help="检查库里网站来源链接，生成删除死链的 SQL（需在国内网络运行）")
    args = parser.parse_args()
    if args.find_dead_links is not None:
        find_dead_links(args.find_dead_links or None)
    elif args.enrich_existing:
        enrich_existing(dry_run=args.dry_run)
    else:
        run(dry_run=args.dry_run, report_path=args.report, only=args.only, scope=args.scope)
