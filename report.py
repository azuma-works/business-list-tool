"""CSV レポート出力部 (Google スプレッドシートへそのまま取り込める形式)."""

from __future__ import annotations

import csv
from pathlib import Path

from collect import Business
from diagnose import Diagnostics, mobile_label, ssl_label

CSV_COLUMNS = [
    "事業者名",
    "業種",
    "所在地",
    "WebサイトURL",
    "スマホ対応",
    "SSL",
    "表示速度スコア",
    "気になる点",
]

NO_WEBSITE_SUMMARY = "Webサイトがなく、オンラインで見つけてもらいにくい状態です。"


def build_row(business: Business, diag: Diagnostics | None, summary: str = "") -> dict:
    """1 事業者分の CSV 行を組み立てる純関数.

    Web サイトがない事業者は診断列を「―」にし、気になる点にその旨を入れる。
    """
    if not business.has_website or diag is None:
        return {
            "事業者名": business.name,
            "業種": business.industry,
            "所在地": business.address,
            "WebサイトURL": "なし",
            "スマホ対応": "―",
            "SSL": "―",
            "表示速度スコア": "―",
            "気になる点": NO_WEBSITE_SUMMARY,
        }
    return {
        "事業者名": business.name,
        "業種": business.industry,
        "所在地": business.address,
        "WebサイトURL": business.website,
        "スマホ対応": mobile_label(diag.mobile),
        "SSL": ssl_label(diag.ssl_ok),
        "表示速度スコア": str(diag.score) if diag.score is not None else "取得失敗",
        "気になる点": summary,
    }


def write_csv(rows: list[dict], path: Path) -> None:
    """UTF-8 BOM 付き CSV で書き出す (Excel / スプレッドシートで文字化けしない)."""
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
