"""Web サイトの診断部.

  - 表示速度: PageSpeed Insights API (公式・無料・キー不要)
    strategy=mobile で Lighthouse の performance スコアを取得する。
  - スマホ対応: 対象ページの HTML を取得し、viewport メタタグの有無で判定する。
    (Lighthouse の viewport 監査は現行の PageSpeed API では返らなくなったため使わない)
  - SSL: HTTPS リクエスト (プロキシ環境変数を尊重) で確認し、判定できない場合は対象ホストへの直接 TLS 接続で確認する。

診断に失敗しても例外で落とさず、取得失敗として記録して処理を続ける。
"""

from __future__ import annotations

import json
import re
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
    mobile: bool | None = None    # ページに viewport メタタグがあれば True (スマホ対応)
    ssl_ok: bool | None = None    # TLS 接続・証明書検証が通れば True
    failed: bool = False          # PageSpeed 取得自体に失敗したか


def parse_pagespeed(body: dict) -> tuple[int | None, bool | None]:
    """PageSpeed API の応答 JSON から (スコア, スマホ対応) を取り出す純関数.

    スマホ対応は現行 Lighthouse が viewport 監査を返さないため常に None を返し、
    実際の判定は check_mobile_viewport (HTML の viewport メタタグ確認) で行う。
    """
    lighthouse = body.get("lighthouseResult", {})
    categories = lighthouse.get("categories", {})
    performance = categories.get("performance", {})
    raw_score = performance.get("score")
    score = round(raw_score * 100) if isinstance(raw_score, (int, float)) else None
    return score, None


_VIEWPORT_META_RE = re.compile(r'<meta[^>]*\bname\s*=\s*["\']?viewport\b', re.IGNORECASE)


def has_viewport_meta(html: str) -> bool:
    """HTML 文字列に viewport メタタグが含まれるかを返す純関数."""
    return bool(_VIEWPORT_META_RE.search(html))


def check_mobile_viewport(url: str, timeout: float = 15.0) -> bool | None:
    """対象ページの HTML を取得し、viewport メタタグの有無でスマホ対応を判定する.

    戻り値: 有=True / 無=False / 取得できず判定不能=None。
    """
    request = urllib.request.Request(
        url, headers={"User-Agent": "business-list-tool/0.1"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            charset = resp.headers.get_content_charset() or "utf-8"
            raw = resp.read(300_000)
    except Exception:
        return None
    return has_viewport_meta(raw.decode(charset, errors="replace"))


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


def _ssl_via_https_request(url: str, timeout: float) -> bool | None:
    """HTTPS リクエスト (プロキシ環境変数を尊重) で TLS を確認する.

    応答が返れば (HTTP エラーでも) TLS は成立しているので True。
    証明書エラー等の TLS 失敗は False。それ以外は判定不能として None。
    """
    request = urllib.request.Request(url, headers={"User-Agent": "business-list-tool/0.1"})
    try:
        with urllib.request.urlopen(request, timeout=timeout):
            return True
    except urllib.error.HTTPError:
        return True  # HTTP エラーでも TLS ハンドシェイクは成立している
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, ssl.SSLError):
            return False
        return None
    except Exception:
        return None


def _ssl_via_direct(url: str, timeout: float) -> bool | None:
    """対象ホスト :443 へ直接 TLS 接続を試みる.

    証明書検証が成功すれば True、TLS の問題があれば False、
    判定できない場合 (名前解決失敗・タイムアウト・中間装置の介在が
    疑われる応答) は None。
    """
    host = urllib.parse.urlparse(url).hostname
    if not host:
        return None
    context = ssl.create_default_context()
    try:
        sock = socket.create_connection((host, 443), timeout=timeout)
    except socket.gaierror:
        return None
    except ConnectionRefusedError:
        return False  # 443 で待ち受けていない = HTTPS 未対応とみなす
    except (TimeoutError, OSError):
        return None
    try:
        with sock:
            with context.wrap_socket(sock, server_hostname=host):
                return True
    except ssl.SSLError as exc:
        # 相手が TLS で応答していない場合は中間装置 (プロキシ等) の
        # 介在が疑われるため、サイト側の問題と断定しない
        if "WRONG_VERSION_NUMBER" in str(exc):
            return None
        return False
    except (ConnectionError, TimeoutError, OSError):
        return None


def check_ssl(url: str, timeout: float = 10.0) -> bool | None:
    """SSL (HTTPS) 対応を確認する.

    まず HTTPS リクエスト (プロキシ環境でも動作) で確認し、
    判定できない場合に直接 TLS 接続で確認する。
    戻り値: 有=True / 無=False / 不明=None。
    """
    if not urllib.parse.urlparse(url).hostname:
        return None
    result = _ssl_via_https_request(url, timeout)
    if result is not None:
        return result
    return _ssl_via_direct(url, timeout)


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
    """1 件分の診断 (PageSpeed + viewport + SSL) をまとめて実行する."""
    score, _unused_mobile, failed = check_pagespeed(url)
    mobile = check_mobile_viewport(url)
    ssl_ok = check_ssl(url)
    return Diagnostics(score=score, mobile=mobile, ssl_ok=ssl_ok, failed=failed)
