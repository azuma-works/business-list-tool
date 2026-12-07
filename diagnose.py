"""Web サイトの診断部.

  - 表示速度・スマホ対応: PageSpeed Insights API (公式・無料・キー不要)
    strategy=mobile で Lighthouse の performance スコアと viewport 監査を取得する。
  - SSL: 対象ホストへ実際に TLS 接続し、証明書検証が通るかを確認する。

診断に失敗しても例外で落とさず、取得失敗として記録して処理を続ける。
"""

from __future__ import annotations

import json
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

PAGESPEED_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"


@dataclass
class Diagnostics:
    score: int | None = None      # PageSpeed performance スコア (0-100)
    mobile: bool | None = None    # viewport 監査が通れば True (スマホ対応)
    ssl_ok: bool | None = None    # TLS 接続・証明書検証が通れば True
    failed: bool = False          # PageSpeed 取得自体に失敗したか


def parse_pagespeed(body: dict) -> tuple[int | None, bool | None]:
    """PageSpeed API の応答 JSON から (スコア, スマホ対応) を取り出す純関数."""
    lighthouse = body.get("lighthouseResult", {})
    categories = lighthouse.get("categories", {})
    performance = categories.get("performance", {})
    raw_score = performance.get("score")
    score = round(raw_score * 100) if isinstance(raw_score, (int, float)) else None

    audits = lighthouse.get("audits", {})
    viewport = audits.get("viewport", {})
    viewport_score = viewport.get("score")
    mobile = (viewport_score == 1) if isinstance(viewport_score, (int, float)) else None
    return score, mobile


def check_pagespeed(url: str, timeout: float = 120.0) -> tuple[int | None, bool | None, bool]:
    """PageSpeed Insights API を実行し (スコア, スマホ対応, 失敗フラグ) を返す."""
    params = urllib.parse.urlencode(
        {"url": url, "strategy": "mobile", "category": "performance"}
    )
    request = urllib.request.Request(
        url=f"{PAGESPEED_URL}?{params}",
        headers={"User-Agent": "business-list-tool/0.1"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError):
        return None, None, True
    score, mobile = parse_pagespeed(body)
    if score is None and mobile is None:
        return None, None, True
    return score, mobile, False


def check_ssl(url: str, timeout: float = 10.0) -> bool | None:
    """対象ホスト :443 へ TLS 接続を試みる.

    戻り値: 接続・証明書検証が成功すれば True、TLS の問題があれば False、
    ホスト名を解決できない等で判定できない場合は None。
    """
    host = urllib.parse.urlparse(url).hostname
    if not host:
        return None
    context = ssl.create_default_context()
    try:
        with socket.create_connection((host, 443), timeout=timeout) as sock:
            with context.wrap_socket(sock, server_hostname=host):
                return True
    except socket.gaierror:
        return None
    except (ssl.SSLError, ConnectionError, TimeoutError, OSError):
        return False


def ssl_label(value: bool | None) -> str:
    """SSL 判定結果の表示ラベル."""
    if value is True:
        return "有"
    if value is False:
        return "無"
    return "不明"


def mobile_label(value: bool | None) -> str:
    """スマホ対応の表示ラベル."""
    if value is True:
        return "対応"
    if value is False:
        return "要改善"
    return "取得失敗"


def diagnose(url: str) -> Diagnostics:
    """1 件分の診断 (PageSpeed + SSL) をまとめて実行する."""
    score, mobile, failed = check_pagespeed(url)
    ssl_ok = check_ssl(url)
    return Diagnostics(score=score, mobile=mobile, ssl_ok=ssl_ok, failed=failed)
