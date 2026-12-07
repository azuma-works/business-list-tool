"""サイトの「気になる点」要約部.

環境変数 OPENAI_API_KEY があれば OpenAI 互換 API で 1〜2 行の要約を生成し、
失敗時やキー未設定時は診断結果からのルールベース要約にフォールバックする
(決定的に動作し、結果を偽装しない)。
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

from diagnose import Diagnostics


def rule_based_summary(diag: Diagnostics) -> str:
    """診断結果から気になる点を 1〜2 行で組み立てる純関数."""
    if diag.failed:
        return "診断情報を取得できませんでした。サイトの応答状況そのものの確認が必要です。"

    points: list[str] = []
    if diag.score is not None:
        if diag.score < 50:
            points.append("表示速度が遅く、訪問者の離脱につながりやすい状態です")
        elif diag.score < 90:
            points.append("表示速度に改善の余地があります")
    if diag.ssl_ok is False:
        points.append("SSL（HTTPS）に対応しておらず、ブラウザで警告が表示されます")
    if diag.mobile is False:
        points.append("スマホ表示の最適化（viewport 設定）に課題があります")

    if not points:
        return "大きな問題は見当たりません。表示速度・スマホ対応・SSLはいずれも良好です。"
    return "。".join(points[:2]) + "。"


def llm_summary(name: str, url: str, diag: Diagnostics) -> str | None:
    """OpenAI 互換 API で要約を生成する. 失敗時は None を返し呼び出し側が代替する."""
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        return None
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")

    facts = (
        f"事業者名: {name}\nURL: {url}\n"
        f"表示速度スコア(モバイル): {diag.score}\n"
        f"スマホ対応(viewport監査): {diag.mobile}\n"
        f"SSL: {diag.ssl_ok}\n"
    )
    payload = {
        "model": model,
        "temperature": 0.2,
        "messages": [
            {
                "role": "system",
                "content": (
                    "あなたは中小企業向けにホームページ改善を提案する営業支援アシスタントです。"
                    "診断結果から、サイトの気になる点を日本語で1〜2行に要約してください。"
                    "事実にないことは書かないでください。"
                ),
            },
            {"role": "user", "content": facts},
        ],
    }
    request = urllib.request.Request(
        url=f"{base_url}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        text = body["choices"][0]["message"]["content"].strip()
        return text or None
    except (urllib.error.HTTPError, urllib.error.URLError, KeyError, IndexError, TypeError):
        return None


def summarize(name: str, url: str, diag: Diagnostics) -> str:
    """LLM 要約を試し、だめならルールベース要約を返す."""
    return llm_summary(name, url, diag) or rule_based_summary(diag)
