"""离线测试：绝不调用真实翻译接口或业务数据库。"""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import translate_document as worker


def source_fixture():
    return {"schema_version": 1, "language": "en", "fulltext_confirmed": True,
            "synthetic_fixture": True, "metadata": {"title": "Synthetic classroom notes"},
            "blocks": [
                {"id": "h1", "kind": "heading", "level": 1, "source_page": 1, "text": "Observation notes"},
                {"id": "p1", "kind": "paragraph", "source_page": 1,
                 "text": "We recorded 24 play episodes over 3 days. These notes are a technical example, not research evidence."},
                {"id": "p2", "kind": "paragraph", "source_page": 1,
                 "text": "In this invented example, n = 24 and p < .05 are placeholders [1]. No educational conclusion follows."},
                {"id": "r1", "kind": "reference", "source_page": 1,
                 "text": "[1] Synthetic reference for software testing only. 2026."}]}


TRANSLATIONS = ["观察记录", "我们在3天内记录了24次游戏片段。这些记录只是技术示例，不能作为研究证据。",
                "在此虚构示例中，n = 24和p < .05只是占位符[1]。这些内容不能得出任何教育结论。",
                "[1] Synthetic reference for software testing only. 2026."]


def payload_fixture(source=None):
    source = source or source_fixture()
    return {"source_hash": worker.digest(source), "model": "manual-synthetic-fixture",
            "prompt_version": worker.PROMPT_VERSION, "finish_reason": "stop",
            "blocks": [{"id": c["id"], "text": text} for c, text in zip(worker.chunks_for(source), TRANSLATIONS)]}


class IntegrityTests(unittest.TestCase):
    def setUp(self):
        self.source = source_fixture()
        self.chunks = worker.chunks_for(self.source)
        self.payload = payload_fixture(self.source)

    def test_ids_missing_duplicate_extra_and_order_rejected(self):
        for ids in [[0, 1, 2], [0, 1, 1, 3], [0, 1, 2, 3, 3], [1, 0, 2, 3]]:
            with self.subTest(ids=ids):
                payload = copy.deepcopy(self.payload)
                payload["blocks"] = [payload["blocks"][i] for i in ids]
                with self.assertRaises(worker.TranslationError):
                    worker.validate_translation(self.chunks, payload)

    def test_truncation_blank_english_and_missing_stat_rejected(self):
        for change in [lambda p: p.update(finish_reason="length"),
                       lambda p: p["blocks"][1].update(text=" "),
                       lambda p: p["blocks"][1].update(text=self.chunks[1]["text"]),
                       lambda p: p["blocks"][2].update(text=TRANSLATIONS[2].replace("p <", "p >"))]:
            payload = copy.deepcopy(self.payload)
            change(payload)
            with self.assertRaises(worker.TranslationError):
                worker.validate_translation(self.chunks, payload)

    def test_numbers_citations_references_must_survive(self):
        for index, before, after in [(1, "24", "25"), (2, "[1]", "[2]"), (3, "2026", "2027")]:
            with self.subTest(index=index):
                payload = copy.deepcopy(self.payload)
                payload["blocks"][index]["text"] = payload["blocks"][index]["text"].replace(before, after)
                with self.assertRaises(worker.TranslationError):
                    worker.validate_translation(self.chunks, payload)
        worker.validate_translation(self.chunks, self.payload)

    def test_narrative_author_year_citation_must_remain_verbatim(self):
        chunks = [{"id": "p::0001", "kind": "paragraph", "text": "Smith et al. (2024) described this example."}]
        good = {"finish_reason": "stop", "blocks": [{"id": "p::0001", "text": "Smith et al. (2024)描述了这个示例。"}]}
        worker.validate_translation(chunks, good)
        good["blocks"][0]["text"] = "史密斯等人(2024)描述了这个示例。"
        with self.assertRaises(worker.TranslationError):
            worker.validate_translation(chunks, good)

    def test_fulltext_and_pdf_review_gate(self):
        self.source["fulltext_confirmed"] = False
        with self.assertRaises(worker.TranslationError):
            worker.validate_source(self.source)
        self.source["fulltext_confirmed"] = True
        self.source["extraction"] = {"review_required": True}
        with self.assertRaises(worker.TranslationError):
            worker.validate_source(self.source)
        worker.validate_source(self.source, True)
        self.source["extraction"]["fatal"] = True
        with self.assertRaises(worker.TranslationError):
            worker.validate_source(self.source, True)

    def test_pdf_draft_needs_confirmation_and_scan_cannot_be_approved(self):
        try:
            import pymupdf as fitz
        except ImportError:
            self.skipTest("未安装可选 PyMuPDF；基础 Word 翻译功能不依赖它")
        with tempfile.TemporaryDirectory() as directory:
            pdf = Path(directory) / "source.pdf"
            out = Path(directory) / "draft.json"
            document = fitz.open()
            page = document.new_page()
            page.insert_textbox(fitz.Rect(40, 40, 260, 400), "A synthetic paragraph for extraction testing. " * 8)
            page.insert_textbox(fitz.Rect(320, 40, 550, 400), "A second column requires reading order review. " * 8)
            document.save(pdf)
            document.close()
            worker.prepare_pdf(pdf, out, {"title": "Synthetic PDF test"})
            draft = worker.read_json(out)
            self.assertTrue(draft["blocks"])
            self.assertTrue(draft["extraction"]["warnings"])
            self.assertFalse(draft["fulltext_confirmed"])
            with self.assertRaises(worker.TranslationError):
                worker.validate_source(draft, True)
            draft["fulltext_confirmed"] = True
            worker.validate_source(draft, True)
            blank = fitz.open()
            blank.new_page()
            blank.save(Path(directory) / "scan.pdf")
            blank.close()
            worker.prepare_pdf(Path(directory) / "scan.pdf", out, {"title": "Blank PDF test"})
            draft = worker.read_json(out)
            self.assertTrue(draft["extraction"]["fatal"])

    def test_chunk_boundary_does_not_split_author_year_citation(self):
        self.source["blocks"] = [{"id": "long", "kind": "paragraph", "text":
            "Text. " * 295 + "(A synthetic author, 2026) " + "More text. " * 30}]
        chunks = worker.chunks_for(self.source)
        self.assertTrue(any("(A synthetic author, 2026)" in c["text"] for c in chunks))
        self.assertEqual("".join(c["text"] for c in chunks), self.source["blocks"][0]["text"])

    def test_wrong_source_never_creates_docx(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "output.docx"
            self.source["blocks"][1]["text"] += " Added source sentence."
            with self.assertRaises(worker.TranslationError):
                worker.build_docx(self.source, self.payload, output)
            self.assertFalse(output.exists())

    def test_long_block_split_stable_and_lossless(self):
        self.source["blocks"] = [{"id": "long", "kind": "paragraph", "text": "A test sentence. " * 500}]
        chunks = worker.chunks_for(self.source)
        self.assertGreater(len(chunks), 1)
        self.assertEqual(chunks, worker.chunks_for(self.source))
        self.assertEqual("".join(chunk["text"] for chunk in chunks), self.source["blocks"][0]["text"])

    def test_failed_request_has_bounded_retry_and_hides_error_body(self):
        with patch.object(worker.request, "urlopen", side_effect=ValueError("private response")) as call:
            with patch.object(worker.time, "sleep"):
                with self.assertRaisesRegex(worker.TranslationError, "翻译请求") as raised:
                    worker.request_translation([self.chunks[0]], "test", "secret", retries=1)
                self.assertEqual(call.call_count, 2)
                self.assertNotIn("private response", str(raised.exception))

    def test_cache_resume_bound_to_source_and_model(self):
        calls = []
        lookup = {row["id"]: row["text"] for row in self.payload["blocks"]}
        def requester(chunks, model):
            calls.append(model)
            return {"finish_reason": "stop", "blocks": [{"id": c["id"], "text": lookup[c["id"]]} for c in chunks]}
        with tempfile.TemporaryDirectory() as directory:
            first = worker.translate_source(self.source, directory, "one", requester=requester)
            worker.translate_source(self.source, directory, "one", requester=lambda *_: self.fail("缓存未恢复"))
            worker.translate_source(self.source, directory, "two", requester=requester)
            self.assertEqual(calls.count("one"), 3)
            self.assertEqual(calls.count("two"), 3)
            self.assertEqual(first["source_hash"], worker.digest(self.source))
            changed = copy.deepcopy(self.source)
            changed["metadata"]["title"] += " changed"
            worker.translate_source(changed, directory, "two", requester=requester)
            self.assertEqual(calls.count("two"), 6)

    def test_later_chunk_failure_produces_no_final_document(self):
        with tempfile.TemporaryDirectory() as directory:
            src, output, translated = [Path(directory) / name for name in ["source.json", "final.docx", "translated.json"]]
            worker.write_json(src, self.source)
            with patch.object(worker, "request_translation", side_effect=[
                    {"finish_reason": "stop", "blocks": [self.payload["blocks"][0]]},
                    worker.TranslationError("second chunk failed")]):
                with patch.dict(worker.os.environ, {"DEEPSEEK_API_KEY": "test-placeholder"}):
                    code = worker.main(["translate", str(src), str(output), "--cache-dir", str(Path(directory) / "cache"),
                                        "--translation-json", str(translated)])
            self.assertEqual(code, 1)
            self.assertFalse(output.exists())
            self.assertFalse(translated.exists())

    def test_docx_has_native_headings_text_and_no_images(self):
        from docx import Document
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "final.docx"
            worker.build_docx(self.source, self.payload, output, parallel=True)
            doc = Document(output)
            paragraphs = doc.paragraphs
            self.assertIn("观察记录", [p.text for p in paragraphs if p.style.name == "Heading 1"])
            self.assertIn(TRANSLATIONS[1], [p.text for p in paragraphs])
            self.assertIn(self.source["blocks"][1]["text"], [p.text for p in paragraphs])
            with ZipFile(output) as package:
                self.assertFalse(any(name.startswith("word/media/") for name in package.namelist()))
            self.assertAlmostEqual(doc.sections[0].page_width.mm, 210, places=0)


if __name__ == "__main__":
    unittest.main()
