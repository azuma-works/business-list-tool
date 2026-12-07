"""事業者情報の収集部.

取得方法は公式 API のみ (スクレイピングは行わない):
  - 本番: Google Places API (New) の Text Search + Place Details
  - モック: data/sample_businesses.json のサンプルデータ

Places API の利用には環境変数 GOOGLE_PLACES_API_KEY が必要。
キーがない場合は結果を偽装せず、明確なメッセージとともに例外を投げる。
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
PLACES_DETAIL_URL = "https://places.googleapis.com/v1/places/{place_id}"


class CollectError(RuntimeError):
    """収集に関するエラー."""


@dataclass
class Business:
    name: str
    industry: str
    address: str
    website: str = ""  # 空文字 = Web サイトなし

    @property
    def has_website(self) -> bool:
        return bool(self.website)


def load_mock(path: Path, industry: str | None = None, limit: int | None = None) -> list[Business]:
    """モック用サンプルデータを読み込む. industry 指定時はその業種のみ返す."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise CollectError(f"サンプルデータが見つかりません: {path}") from exc
    businesses = [
        Business(
            name=item["name"],
            industry=item["industry"],
            address=item["address"],
            website=item.get("website", ""),
        )
        for item in raw
    ]
    if industry:
        businesses = [b for b in businesses if b.industry == industry]
    if limit:
        businesses = businesses[:limit]
    return businesses


def _places_request(url: str, api_key: str, payload: dict | None, field_mask: str) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        url=url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "X-Goog-Api-Key": api_key,
            "X-Goog-FieldMask": field_mask,
        },
        method="POST" if payload is not None else "GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise CollectError(f"Places API が HTTP {exc.code} を返しました: {detail}") from exc
    except urllib.error.URLError as exc:
        raise CollectError(f"Places API へ接続できませんでした: {exc.reason}") from exc


def fetch_places(area: str, industry: str, limit: int | None = None) -> list[Business]:
    """Google Places API (New) で地域×業種の事業者を収集する.

    Text Search は 1 クエリ最大 60 件 (20 件 × 3 ページ) までしか返さない。
    """
    api_key = os.environ.get("GOOGLE_PLACES_API_KEY", "").strip()
    if not api_key:
        raise CollectError(
            "環境変数 GOOGLE_PLACES_API_KEY が設定されていません。"
            "キーを用意できない場合は --mock でサンプルデータを使ってください。"
        )

    max_results = limit or 60
    businesses: list[Business] = []
    page_token: str | None = None

    while len(businesses) < max_results:
        payload: dict = {
            "textQuery": f"{area} {industry}",
            "languageCode": "ja",
            "pageSize": min(20, max_results - len(businesses)),
        }
        if page_token:
            payload["pageToken"] = page_token
        body = _places_request(
            PLACES_SEARCH_URL,
            api_key,
            payload,
            "places.id,places.displayName,places.formattedAddress,nextPageToken",
        )
        for place in body.get("places", []):
            place_id = place.get("id", "")
            website = ""
            if place_id:
                detail = _places_request(
                    PLACES_DETAIL_URL.format(place_id=place_id),
                    api_key,
                    None,
                    "websiteUri",
                )
                website = detail.get("websiteUri", "")
            businesses.append(
                Business(
                    name=place.get("displayName", {}).get("text", ""),
                    industry=industry,
                    address=place.get("formattedAddress", ""),
                    website=website,
                )
            )
            if len(businesses) >= max_results:
                break
        page_token = body.get("nextPageToken")
        if not page_token:
            break
    return businesses
