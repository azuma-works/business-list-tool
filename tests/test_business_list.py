"""純関数の単体テスト (ネットワークには一切アクセスしない)."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from collect import Business, load_mock
from diagnose import Diagnostics, check_ssl, has_viewport_meta, mobile_label, parse_pagespeed, ssl_label
from report import NO_WEBSITE_SUMMARY, build_row
from summarize import rule_based_summary

ROOT = Path(__file__).resolve().parent.parent


class TestLabels(unittest.TestCase):
    def test_ssl_label(self):
        self.assertEqual(ssl_label(True), "有")
        self.assertEqual(ssl_label(False), "無")
        self.assertEqual(ssl_label(None), "不明")

    def test_mobile_label(self):
        self.assertEqual(mobile_label(True), "対応")
        self.assertEqual(mobile_label(False), "要改善")
        self.assertEqual(mobile_label(None), "取得失敗")


class TestParsePagespeed(unittest.TestCase):
    def test_parse_full_response(self):
        body = {
            "lighthouseResult": {
                "categories": {"performance": {"score": 0.73}},
                "audits": {"viewport": {"score": 1}},
            }
        }
        score, mobile = parse_pagespeed(body)
        self.assertEqual(score, 73)
        # スマホ対応は PageSpeed からは判定せず常に None (HTML 側で判定する)
        self.assertIsNone(mobile)

    def test_has_viewport_meta(self):
        self.assertTrue(has_viewport_meta('<meta name="viewport" content="width=device-width">'))
        self.assertTrue(has_viewport_meta("<META NAME='viewport' content='width=device-width'>"))
        self.assertFalse(has_viewport_meta('<meta charset="utf-8"><title>x</title>'))

    def test_check_ssl_invalid_url(self):
        # ホスト名のない URL はネットワークに触れず None (不明)
        self.assertIsNone(check_ssl("not-a-url"))

    def test_parse_empty_response(self):
        self.assertEqual(parse_pagespeed({}), (None, None))


class TestRuleBasedSummary(unittest.TestCase):
    def test_all_good(self):
        summary = rule_based_summary(Diagnostics(score=95, mobile=True, ssl_ok=True))
        self.assertIn("大きな問題は見当たりません", summary)

    def test_slow_and_no_ssl(self):
        summary = rule_based_summary(Diagnostics(score=30, mobile=True, ssl_ok=False))
        self.assertIn("表示速度が遅く", summary)
        self.assertIn("SSL", summary)

    def test_mobile_issue(self):
        summary = rule_based_summary(Diagnostics(score=95, mobile=False, ssl_ok=True))
        self.assertIn("スマホ表示の最適化", summary)

    def test_failed(self):
        summary = rule_based_summary(Diagnostics(failed=True))
        self.assertIn("取得できませんでした", summary)


class TestBuildRow(unittest.TestCase):
    def test_row_with_website(self):
        business = Business(
            name="テスト美容室",
            industry="美容室",
            address="東京都中央区銀座",
            website="https://example.com/",
        )
        diag = Diagnostics(score=82, mobile=True, ssl_ok=True)
        row = build_row(business, diag, "要約テキスト")
        self.assertEqual(row["事業者名"], "テスト美容室")
        self.assertEqual(row["WebサイトURL"], "https://example.com/")
        self.assertEqual(row["スマホ対応"], "対応")
        self.assertEqual(row["SSL"], "有")
        self.assertEqual(row["表示速度スコア"], "82")
        self.assertEqual(row["気になる点"], "要約テキスト")

    def test_row_without_website(self):
        business = Business(name="サイトなし美容室", industry="美容室", address="東京都中央区月島")
        row = build_row(business, None)
        self.assertEqual(row["WebサイトURL"], "なし")
        self.assertEqual(row["スマホ対応"], "―")
        self.assertEqual(row["気になる点"], NO_WEBSITE_SUMMARY)

    def test_row_pagespeed_failed(self):
        business = Business(
            name="取得失敗カフェ",
            industry="カフェ",
            address="東京都中央区京橋",
            website="https://example.com/",
        )
        row = build_row(business, Diagnostics(failed=True, ssl_ok=True), "要約")
        self.assertEqual(row["表示速度スコア"], "取得失敗")
        self.assertEqual(row["スマホ対応"], "取得失敗")


class TestLoadMock(unittest.TestCase):
    def test_filter_by_industry(self):
        businesses = load_mock(ROOT / "data" / "sample_businesses.json", industry="美容室")
        self.assertEqual(len(businesses), 3)
        self.assertTrue(all(b.industry == "美容室" for b in businesses))

    def test_limit(self):
        businesses = load_mock(ROOT / "data" / "sample_businesses.json", limit=2)
        self.assertEqual(len(businesses), 2)


if __name__ == "__main__":
    unittest.main()
