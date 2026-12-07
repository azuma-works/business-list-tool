# 営業先リスト収集ツール（サンプル実装）

地域（市区町村）と業種を指定すると、該当する事業者を集めて一覧化するツールのサンプル実装です。
CrowdWorks 案件「地域・業種で営業先リストを集める仕組みの構築」（13635468）の実現可能性検証として作成しました。

## 概要

1. **収集**: Google Places API（公式 API）で地域×業種の事業者を取得（事業者名・業種・所在地・WebサイトURL）
2. **診断**: Webサイトがある事業者について
   - 表示速度・スマホ対応 … PageSpeed Insights API（公式・無料、モバイル戦略）で Lighthouse スコアと viewport 監査を取得
   - SSL … 対象ホストへ実際に TLS 接続し、証明書検証が通るかを確認
3. **要約**: 生成 AI（OpenAI 互換 API、任意）でサイトの気になる点を 1〜2 行に要約。未設定時は診断結果からのルールベース要約に自動で切り替わります
4. **出力**: CSV（UTF-8 BOM 付き、そのまま Google スプレッドシート / Excel に取り込み可能）

## 取得方法について

- 事業者情報は **公式 API（Google Places API）のみ** で取得します。スクレイピングは行いません
- 個人の氏名・メールアドレスなどの個人情報は収集しません
- API の利用料・キーはクライアント側でご用意いただく想定です（本サンプルはキーなしで試せるモックモード付き）

## 使い方

```bash
# サンプルデータで試す（API キー不要。診断は実サイトに対して実際に実行されます）
python3 main.py --area 中央区 --industry 美容室 --mock

# 本番取得（Google Places API キーが必要）
export GOOGLE_PLACES_API_KEY=xxxxx
python3 main.py --area 中央区 --industry 美容室 --out result.csv

# 生成 AI 要約を使う場合（任意）
export OPENAI_API_KEY=xxxxx
```

オプション: `--out` 出力先 CSV（既定 `result.csv`）、`--limit` 最大取得件数

出力 CSV の列: 事業者名／業種／所在地／WebサイトURL／スマホ対応／SSL／表示速度スコア／気になる点

## テスト

```bash
python3 -m unittest discover -s tests -v
```

ネットワークにアクセスしない純関数のテストのみです。

## 制限事項

- **Places API の Text Search は 1 クエリ最大 60 件**（20 件 × 3 ページ）までしか返しません。広い地域で全件を集める場合は、地域を細分化して複数クエリに分ける設計が必要です
- **PageSpeed Insights API は 1 件あたり数十秒かかります**。数百件規模では並列化やキュー処理が前提になります。またキーなし利用には共有クォータがあり、混雑時は取得失敗になることがあります（その場合は CSV に「取得失敗」と記録し、処理は継続します）
- PageSpeed の無料クォータ・料金体系は Google の規約に従います。Places API は従量課金です
- スマホ対応の判定は Lighthouse の viewport 監査を指標にしています。実機表示の完全な再現ではありません
- SSL 確認は HTTPS リクエスト（プロキシ環境変数を尊重）を優先し、判定できない場合は直接 TLS 接続で確認します。実行環境のネットワーク制限で対象サイトへ到達できない場合、結果は「不明」になります
- モックモードの事業者名・住所はサンプル（架空）ですが、WebサイトURLは実在サイトのため診断結果は実測値です

## ファイル構成

| ファイル | 役割 |
|---|---|
| `main.py` | CLI エントリポイント |
| `collect.py` | 収集部（Places API / モックデータ） |
| `diagnose.py` | 診断部（PageSpeed Insights API / SSL 実接続） |
| `summarize.py` | 要約部（生成 AI / ルールベース） |
| `report.py` | CSV 出力部 |
| `data/sample_businesses.json` | モック用サンプルデータ |
| `tests/` | 単体テスト |

Python 3 標準ライブラリのみで動作します（追加インストール不要）。
