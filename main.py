#!/usr/bin/env python3
"""営業先リスト収集ツール (サンプル実装).

地域と業種を指定すると、該当する事業者を公式 API で集めて一覧化し、
Web サイトがある事業者については PageSpeed Insights API で
スマホ対応・表示速度を確認、SSL は実接続で確認し、
生成 AI (未設定時はルールベース) で気になる点を 1〜2 行に要約して
CSV に出力する。

使い方:
  python3 main.py --area 中央区 --industry 美容室            # Places API (要 GOOGLE_PLACES_API_KEY)
  python3 main.py --area 中央区 --industry 美容室 --mock     # サンプルデータで試す
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from collect import CollectError, fetch_places, load_mock
from diagnose import diagnose
from report import build_row, write_csv
from summarize import summarize

ROOT = Path(__file__).resolve().parent
MOCK_DATA = ROOT / "data" / "sample_businesses.json"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="営業先リスト収集ツール")
    parser.add_argument("--area", required=True, help="地域 (例: 中央区)")
    parser.add_argument("--industry", required=True, help="業種 (例: 美容室)")
    parser.add_argument("--mock", action="store_true", help="サンプルデータを使う")
    parser.add_argument("--out", default="result.csv", help="出力 CSV パス (既定: result.csv)")
    parser.add_argument("--limit", type=int, default=None, help="最大取得件数")
    args = parser.parse_args(argv)

    try:
        if args.mock:
            businesses = load_mock(MOCK_DATA, industry=args.industry, limit=args.limit)
        else:
            businesses = fetch_places(args.area, args.industry, limit=args.limit)
    except CollectError as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1

    if not businesses:
        print("該当する事業者が見つかりませんでした。")
        return 0

    rows = []
    for business in businesses:
        if business.has_website:
            print(f"診断中: {business.name} ({business.website})")
            diag = diagnose(business.website)
            summary = summarize(business.name, business.website, diag)
            rows.append(build_row(business, diag, summary))
        else:
            rows.append(build_row(business, None))

    out_path = Path(args.out)
    write_csv(rows, out_path)

    with_site = sum(1 for b in businesses if b.has_website)
    print(
        f"完了: {len(businesses)} 件を収集 (Webサイトあり {with_site} 件) "
        f"→ {out_path} に出力しました。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
