"""Regression tests for policy and practice source scrapers."""

import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).resolve().parent))

import fetch_policy
from fetch_policy import (
    PROVINCIAL_EDUCATION_SOURCES,
    ExistingIndex,
    extract_brookings_listing_abstract,
    make_article,
    process_source,
    scrape_moe,
    should_keep_target_content,
    source_for_url,
    to_row,
)
from page_extract import extract_detail, looks_like_byline


class BrookingsListingTests(unittest.TestCase):
    def test_byline_and_date_are_not_treated_as_abstract(self):
        card = BeautifulSoup(
            """
            <article>
              <span class="meta">
                <p class="byline">Rebecca Winthrop</p>
                <p class="date">June 24, 2026</p>
              </span>
            </article>
            """,
            "html.parser",
        ).article

        self.assertIsNone(extract_brookings_listing_abstract(card))

    def test_explicit_summary_is_used_as_abstract(self):
        card = BeautifulSoup(
            """
            <article>
              <p class="byline">Rebecca Winthrop</p>
              <p class="summary">Teachers describe five practical risks of anthropomorphic AI.</p>
            </article>
            """,
            "html.parser",
        ).article

        self.assertEqual(
            extract_brookings_listing_abstract(card),
            "Teachers describe five practical risks of anthropomorphic AI.",
        )


class OmepListingTests(unittest.TestCase):
    def test_uses_detail_title_and_matching_card_date(self):
        base = "https://www.omepworld.org"
        post_path = "/blog_posts_Play.html"
        pages = {
            "/news.html": '<a href="https://other.example/news_post_External.html">Read more</a>',
            "/blog.html": f"""
                <div class="card"><small>April 22, 2026</small>
                  <h5 class="card-title">Wrong title</h5><a href="{post_path}">Read more</a></div>
                <div class="card"><small>May 28, 2026</small>
                  <h5 class="card-title">Play in early childhood</h5><a href="{post_path}">Read more</a></div>
                <a href="blog_posts_Play_FR.html">Français</a>
            """,
            post_path: """<article><h1>Play in early childhood</h1>
                <p>Daily opportunities to play can help young children build social connections.</p></article>""",
        }

        def response(url, **kwargs):
            path = url.removeprefix(base)
            return SimpleNamespace(url=url, content=pages[path], status_code=200, raise_for_status=lambda: None)

        with mock.patch.object(fetch_policy, "safe_get", side_effect=response):
            articles = fetch_policy.scrape_omep()

        self.assertEqual(len(articles), 1)
        self.assertEqual(articles[0]["source_url"], base + post_path)
        self.assertEqual(articles[0]["title_original"], "Play in early childhood")
        self.assertEqual(articles[0]["published_at"], "2026-05-28")
        self.assertIn("social connections", articles[0]["abstract_original"])


class DomesticPolicyFilterTests(unittest.TestCase):
    def test_unrelated_domestic_notice_is_rejected(self):
        self.assertFalse(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "北京市教育委员会关于开展普通高中艺术节活动的通知",
            })
        )

    def test_early_childhood_policy_is_kept(self):
        self.assertTrue(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "关于印发幼儿园保育教育质量评估指南的通知",
            })
        )

    def test_generic_ai_education_policy_is_rejected(self):
        self.assertFalse(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "关于印发人工智能赋能高中教育行动方案的通知",
            })
        )

    def test_early_childhood_navigation_link_is_rejected(self):
        self.assertFalse(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "宁波幼儿师范高等专科学校",
            })
        )

    def test_preschool_education_law_is_kept(self):
        self.assertTrue(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "中华人民共和国学前教育法",
            })
        )

    def test_kindergarten_school_readiness_guidance_is_kept(self):
        self.assertTrue(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "幼儿园入学准备教育指导要点",
            })
        )

    def test_education_powerhouse_blueprint_is_kept_as_strategic_policy(self):
        self.assertTrue(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "中共中央 国务院印发《教育强国建设规划纲要（2024—2035年）》",
            })
        )

    def test_education_powerhouse_action_plan_is_kept_as_strategic_policy(self):
        self.assertTrue(
            should_keep_target_content({
                "module": "policy",
                "region": "domestic",
                "title_original": "制定实施教育强国建设三年行动计划",
            })
        )


class SourceScopeTests(unittest.TestCase):
    def names(self, scope):
        return [name for name, _ in fetch_policy.collect_sources(scope)]

    def test_domestic_is_gov_moe_and_all_bureaus(self):
        names = self.names("domestic")
        self.assertEqual(len(names), 2 + len(PROVINCIAL_EDUCATION_SOURCES) + len(fetch_policy.CITY_EDUCATION_SOURCES))
        self.assertIn("中国政府网政策文件库", names)
        self.assertIn("教育部", names)
        self.assertIn("山西省教育厅", names)
        self.assertNotIn("Harvard Center on the Developing Child", names)

    def test_international_has_no_chinese_government_sources(self):
        self.assertEqual(self.names("international"),
                         ["Brookings Institution", "Harvard Center on the Developing Child", "OMEP"])

    def test_all_is_domestic_then_international(self):
        self.assertEqual(self.names("all"), self.names("domestic") + self.names("international"))


class DeadLinkTests(unittest.TestCase):
    @staticmethod
    def response(status, url):
        return SimpleNamespace(status_code=status, url=url)

    def state(self, status, final_url=None, url="https://jyt.ln.gov.cn/art/2025/1/2/art_1.html"):
        with mock.patch.object(fetch_policy, "safe_get", return_value=self.response(status, final_url or url)):
            return fetch_policy.link_state(url)

    def test_only_not_found_counts_as_dead(self):
        self.assertEqual(self.state(404), "dead")
        self.assertEqual(self.state(410), "dead")
        self.assertEqual(self.state(200), "ok")
        # 境外拦截、反爬、服务器故障：不下结论，绝不删
        for status in (403, 412, 500, 502, 503):
            self.assertEqual(self.state(status), "unknown", status)

    def test_network_errors_are_unknown(self):
        with mock.patch.object(fetch_policy, "safe_get", side_effect=fetch_policy.requests.exceptions.ConnectTimeout()):
            self.assertEqual(fetch_policy.link_state("https://jyt.zj.gov.cn/x.html"), "unknown")

    def test_redirect_to_error_page_is_dead(self):
        self.assertEqual(self.state(200, "https://jyt.yn.gov.cn/404.html"), "dead")
        self.assertEqual(self.state(200, "https://jyt.yn.gov.cn/error/"), "dead")
        self.assertEqual(self.state(200, "https://jyt.yn.gov.cn/zfxxgk/2025/x.html"), "ok")

    def test_dead_needs_two_confirmations(self):
        flaky = [self.response(404, "https://a.gov.cn/x"), self.response(200, "https://a.gov.cn/x")]
        with mock.patch.object(fetch_policy, "safe_get", side_effect=flaky), mock.patch.object(fetch_policy.time, "sleep"):
            self.assertFalse(fetch_policy.confirmed_dead("https://a.gov.cn/x"))
        gone = [self.response(404, "https://a.gov.cn/x")] * 2
        with mock.patch.object(fetch_policy, "safe_get", side_effect=gone), mock.patch.object(fetch_policy.time, "sleep"):
            self.assertTrue(fetch_policy.confirmed_dead("https://a.gov.cn/x"))

    def test_delete_sql_is_ascii_and_limited_to_website_rows(self):
        sql = fetch_policy.dead_links_sql([
            {"id": "00000000-0000-4000-8000-000000000001", "title_original": "辽宁省某通知"},
            {"id": "00000000-0000-4000-8000-000000000002", "title_original": "浙江省某通知"},
        ])
        sql.encode("ascii")
        self.assertIn("doi is null and module in ('policy', 'research_practice')", sql)
        self.assertEqual(sql.count("'00000000-0000-4000-8000-000000000001'::uuid"), 2)
        self.assertIn("dead_links_left", sql)

    def test_combined_sql_ends_with_one_check_query(self):
        cleanup = fetch_policy.CLEANUP_SQL_PATH.read_text(encoding="utf-8")
        sql = fetch_policy.dead_links_sql([{"id": "00000000-0000-4000-8000-000000000001"}], cleanup)
        sql.encode("ascii")
        last = sql.rstrip().rsplit("commit;", 1)[1]
        self.assertEqual(last.count("select\n"), 1)
        for column in ("old_cleanup_functions_left", "brookings_non_literature_left",
                       "international_rows_still_policy", "dead_links_left"):
            self.assertIn(column, last)
        # 没有死链时就是原迁移的检查
        self.assertNotIn("dead_links_left", fetch_policy.dead_links_sql([], cleanup))


class SourceHealthReportTests(unittest.TestCase):
    @staticmethod
    def report(source, error=None, candidates=0):
        return {"source": source, "candidates": candidates, "relevant": 0, "new": 0,
                "dead_links": [], "items": [], "error": error}

    def run_report(self):
        import contextlib
        import io

        reports = [
            self.report("山西省教育厅", error="ConnectionError: refused"),
            self.report("苏州市教育局", error="HTTPError: 404"),
            self.report("江苏省教育厅", candidates=0),
            self.report("教育部", error="ReadTimeout"),
            self.report("Brookings Institution", candidates=12),
        ]
        out = io.StringIO()
        with mock.patch.dict("os.environ", {"GITHUB_ACTIONS": "true"}), contextlib.redirect_stdout(out):
            fetch_policy.print_report(reports, dry_run=True)
        return out.getvalue().splitlines()

    def test_expected_local_site_failures_become_one_notice(self):
        lines = self.run_report()
        warnings = [line for line in lines if line.startswith("::warning")]
        notices = [line for line in lines if line.startswith("::notice")]
        self.assertEqual(len(notices), 1)
        self.assertIn("山西省教育厅", notices[0])
        self.assertIn("苏州市教育局", notices[0])
        self.assertFalse(any("山西省教育厅" in w or "苏州市教育局" in w for w in warnings))

    def test_national_failures_and_empty_local_pages_still_warn(self):
        warnings = [line for line in self.run_report() if line.startswith("::warning")]
        self.assertTrue(any("教育部" in w for w in warnings))
        # 能连上但 0 条候选说明页面改版，境内外都一样，仍要提醒
        self.assertTrue(any("江苏省教育厅" in w for w in warnings))
        self.assertFalse(any("Brookings" in w for w in warnings))


class ProvincialSourceCoverageTests(unittest.TestCase):
    def test_all_provincial_level_regions_are_configured(self):
        expected = {
            "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江",
            "上海", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南",
            "湖北", "湖南", "广东", "广西", "海南", "重庆", "四川", "贵州",
            "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆",
        }
        self.assertEqual({source[0] for source in PROVINCIAL_EDUCATION_SOURCES}, expected)


GOV_DETAIL = """
<html><head>
<meta name="ArticleTitle" content="教育部关于印发《幼儿园督导评估办法》的通知">
<meta name="PubDate" content="2024-02-04 10:30">
<meta name="description" content="教育部门户网站由教育部主办，权威发布教育政策">
</head><body>
<div class="TRS_UEDITOR">
<p>教育部关于印发《幼儿园督导评估办法》的通知教督〔2023〕5号 各省、自治区、直辖市教育厅（教委）：</p>
<p>各省、自治区、直辖市教育厅（教委）：</p>
<p>《幼儿园督导评估办法》已经教育部党组会审议通过，现印发给你们，请遵照执行。</p>
<p>附件：幼儿园督导评估办法.pdf</p>
<p>教育部</p>
<p>2023年12月29日</p>
</div>
<div class="footer"><p>版权所有：中华人民共和国教育部 京ICP备10028400号</p></div>
</body></html>
"""


class PageExtractTests(unittest.TestCase):
    def test_gov_page_date_doc_number_and_abstract(self):
        info = extract_detail(
            GOV_DETAIL.encode("utf-8"),
            "http://www.moe.gov.cn/srcsite/A11/s7057/202402/t20240204_1114341.html",
            "教育部关于印发《幼儿园督导评估办法》的通知",
        )
        self.assertEqual(info["published_at"], "2024-02-04")
        self.assertEqual(info["doc_number"], "教督〔2023〕5号")
        self.assertTrue(info["abstract"].startswith("《幼儿园督导评估办法》已经教育部党组会审议通过"))
        # 整站简介、附件名、落款都不能进摘要
        self.assertNotIn("门户网站", info["abstract"])
        self.assertNotIn(".pdf", info["abstract"])
        self.assertNotIn("2023年12月29日", info["abstract"])

    def test_title_and_doc_number_prefix_is_stripped(self):
        page = """<html><body><div id="zoom">
        <p>教育部办公厅关于开展2025年全国学前教育宣传月活动的通知教基厅函〔2025〕12号 为做好第十四个全国学前教育宣传月活动，现将有关事项通知如下。</p>
        </div></body></html>"""
        info = extract_detail(page, "https://www.gov.cn/zhengce/zhengceku/202505/content_7022357.htm",
                              "教育部办公厅关于开展2025年全国学前教育宣传月活动的通知")
        self.assertTrue(info["abstract"].startswith("为做好第十四个全国学前教育宣传月活动"))
        self.assertEqual(info["doc_number"], "教基厅函〔2025〕12号")

    def test_doc_number_from_pdf_attachment_when_body_is_attachment(self):
        page = """<html><head><meta name="PubDate" content="2026-11-27 09:00"></head><body>
        <div class="view"><a href="./P020261127702875403730.pdf">晋教师〔2026〕4号山西省教育厅关于实施山西省第三期幼儿园名园长培养计划的通知.pdf</a></div>
        </body></html>"""
        info = extract_detail(page, "https://jyt.shanxi.gov.cn/x/t20261127_1.html",
                              "山西省教育厅关于实施山西省第三期幼儿园名园长培养计划的通知")
        self.assertEqual(info["doc_number"], "晋教师〔2026〕4号")
        self.assertIsNone(info["abstract"])

    def test_cited_doc_number_in_body_is_not_taken_as_own(self):
        page = """<html><body><div id="zoom">
        <p>各地应按闽财教〔2020〕7号文件要求及时拨付。</p>
        <p>为提高学前教育经费保障水平，促进学前教育事业持续健康发展，现下达补助资金。</p>
        </div></body></html>"""
        info = extract_detail(page, "https://jyt.fujian.gov.cn/x/t20260903_1.htm",
                              "福建省财政厅福建省教育厅关于下达2026年学前生均公用经费省级补助资金的通知")
        self.assertIsNone(info["doc_number"])
        self.assertTrue(info["abstract"].startswith("各地应按闽财教〔2020〕7号文件要求"))

    def test_normative_document_info_bar_is_not_abstract(self):
        page = """<html><body><div class="article">
        <p>规范性文件统一编号：ZJAC04-2026-0001 有效性：有效政策解读：《关于加快推进杭州市托育教育一体化进程的实施方案》政策解读</p>
        <p>为加快推进托育教育一体化进程，现将《实施方案》印发给你们，请结合实际认真贯彻落实。</p>
        </div></body></html>"""
        info = extract_detail(page, "https://edu.hangzhou.gov.cn/col/x/art/2026/art_1.html",
                              "杭州市教育局等四部门印发《关于加快推进杭州市托育教育一体化进程的实施方案》的通知")
        self.assertTrue(info["abstract"].startswith("为加快推进托育教育一体化进程"))

    def test_english_page_prefers_og_description_and_jsonld_date(self):
        page = """<html><head>
        <meta property="og:description" content="Katharine Sadowski finds that 35 years of policy have not closed the pay gap.">
        <script type="application/ld+json">{"@graph":[{"@type":"Article","datePublished":"2026-08-04T18:03:05+00:00"}]}</script>
        </head><body><article><p>For more than three decades, expanding child care has been a goal.</p></article></body></html>"""
        info = extract_detail(page, "https://www.brookings.edu/articles/child-care-pay/", "Child care pay still lags")
        self.assertEqual(info["published_at"], "2026-08-04")
        self.assertTrue(info["abstract"].startswith("Katharine Sadowski finds"))

    def test_byline_detection(self):
        self.assertTrue(looks_like_byline("Rahm Emanuel, Jon Valant"))
        self.assertTrue(looks_like_byline("2026"))
        self.assertFalse(looks_like_byline("Teachers describe five practical risks of anthropomorphic AI."))


class SourceAttributionTests(unittest.TestCase):
    def test_reposted_moe_document_is_attributed_to_moe(self):
        self.assertEqual(
            source_for_url("http://www.moe.gov.cn/srcsite/A06/s3321/202607/t20260701_1442258.html", "宁夏回族自治区教育厅"),
            "教育部",
        )

    def test_own_site_link_keeps_listing_source(self):
        self.assertEqual(source_for_url("https://jyt.ln.gov.cn/jyt/gk/x.shtml", "辽宁省教育厅"), "辽宁省教育厅")


class MoeListTests(unittest.TestCase):
    def test_relative_links_in_list_are_resolved(self):
        listing = """<html><body><div class="moe-list"><ul id="list">
        <li><a href="./202611/t20261117_1458538.html" title="关于幼儿园保育教育质量的通知">关于幼儿园保育教育…</a><span>2026-11-17</span></li>
        </ul></div></body></html>"""
        fake = SimpleNamespace(content=listing.encode("utf-8"), url="", raise_for_status=lambda: None)
        with mock.patch.object(fetch_policy, "MOE_LIST_PAGES", ["http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/"]), \
             mock.patch.object(fetch_policy, "safe_get", return_value=fake):
            articles = scrape_moe()
        self.assertEqual(len(articles), 1)
        self.assertEqual(articles[0]["source_url"], "http://www.moe.gov.cn/jyb_xxgk/s5743/s5744/202611/t20261117_1458538.html")
        self.assertEqual(articles[0]["title_original"], "关于幼儿园保育教育质量的通知")
        self.assertEqual(articles[0]["published_at"], "2026-11-17")
        self.assertEqual(articles[0]["source_name"], "教育部")


class PolicyPrecisionTests(unittest.TestCase):
    def test_strategic_meeting_news_is_rejected(self):
        self.assertFalse(should_keep_target_content({
            "module": "policy", "region": "domestic",
            "title_original": "陕西省教育厅召开教育强国建设三年行动计划综合改革试点工作调度会",
        }))

    def test_infant_formula_regulation_is_rejected(self):
        self.assertFalse(should_keep_target_content({
            "module": "policy", "region": "domestic",
            "title_original": "市场监管总局办公厅关于印发《婴幼儿配方食品原料等事项备案工作指南》的通知",
        }))

    def test_strategic_exception_ignores_abstract_mentions(self):
        self.assertFalse(should_keep_target_content({
            "module": "policy", "region": "domestic",
            "title_original": "关于做好普通高中招生工作的通知",
            "abstract_original": "为贯彻落实《教育强国建设规划纲要（2024—2035年）》……",
        }))


def _article(title, url, published="2026-11-20"):
    return make_article(title=title, source_name="测试来源", source_url=url,
                        module="policy", region="domestic", published_at=published)


class PipelineTests(unittest.TestCase):
    def test_backlog_items_get_fetched_at_on_publish_day(self):
        now = datetime(2026, 11, 29, 10, tzinfo=timezone(timedelta(hours=8)))
        old = to_row(_article("关于幼儿园收费的通知", "https://a.gov.cn/1", "2025-12-23"), now)
        fresh = to_row(_article("关于幼儿园收费的通知", "https://a.gov.cn/2", "2026-11-25"), now)
        self.assertEqual(old["fetched_at"], "2025-12-23T12:00:00+08:00")
        self.assertEqual(fresh["fetched_at"], now.isoformat())
        self.assertFalse(any(k.startswith("_") for k in old))

    def test_window_follows_cleanup_retention(self):
        from datetime import date
        today = date(2026, 11, 29)

        def practice(url, published):
            return make_article(title="Early childhood brief", source_name="Harvard", source_url=url,
                                module="research_practice", region="international", published_at=published)

        # 实践类与放流同一保留期：366 天前不收，正好 365 天收
        with mock.patch.object(fetch_policy, "PRACTICE_SINCE", "2020-01-01"):
            self.assertFalse(fetch_policy.within_window(practice("https://h/old", "2025-11-28"), today))
            self.assertTrue(fetch_policy.within_window(practice("https://h/kept", "2025-11-29"), today))
        # 政策永久保留，只按固定起始日
        self.assertTrue(fetch_policy.within_window(_article("关于幼儿园督导评估办法的通知", "https://a.gov.cn/p", "2024-02-04"), today))
        self.assertFalse(fetch_policy.within_window(_article("关于幼儿园督导评估办法的通知", "https://a.gov.cn/q", "2023-12-31"), today))
        # 无日期先收，详情页补日期后再判
        self.assertTrue(fetch_policy.within_window(practice("https://h/x", None), today))

    def test_dead_links_and_duplicate_titles_are_skipped(self):
        candidates = [
            _article("关于幼儿园保育教育质量评估的通知", "https://a.gov.cn/dead"),
            _article("关于幼儿园保育教育质量评估的通知", "https://a.gov.cn/ok"),
            _article("关于 幼儿园 保育教育质量评估的通知", "https://b.gov.cn/repost"),
            _article("关于学前教育普及普惠督导评估的公示", "https://a.gov.cn/known"),
        ]

        def fake_detail(url, title):
            if url.endswith("/dead"):
                return {"status": 404}
            return {"status": 200, "published_at": "2026-11-20", "abstract": "为提升保育教育质量，现将有关事项通知如下。",
                    "doc_number": None}

        existing = ExistingIndex(urls={"https://a.gov.cn/known"})
        with mock.patch.object(fetch_policy, "fetch_detail", side_effect=fake_detail), \
             mock.patch.object(fetch_policy, "DETAIL_SLEEP_SECONDS", 0):
            report = process_source("测试来源", candidates, existing, dry_run=True)
        self.assertEqual(report["dead_links"], ["https://a.gov.cn/dead"])
        self.assertEqual([i["url"] for i in report["items"]], ["https://a.gov.cn/ok"])
        self.assertEqual(report["items"][0]["abstract"], "为提升保育教育质量，现将有关事项通知如下。")

    def test_write_retries_after_dropped_connection(self):
        calls = []

        class Table:
            def upsert(self, rows, **_):
                return self

            def execute(self):
                calls.append(1)
                if len(calls) == 1:
                    raise ConnectionError("Server disconnected")

        client = SimpleNamespace(table=lambda _name: Table())
        with mock.patch.object(fetch_policy, "get_supabase", return_value=client), \
             mock.patch.object(fetch_policy.time, "sleep"):
            fetch_policy.upsert_with_retry([{"source_url": "https://a.gov.cn/1"}])
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
