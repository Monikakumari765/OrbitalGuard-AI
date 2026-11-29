"""Cached CelesTrak TLE and NOAA planetary K-index ingestion."""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import httpx

from .propagator import SAMPLE_TLES

logger = logging.getLogger(__name__)

CELESTRAK_ACTIVE_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle"
NOAA_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"
KEY_OBJECT_IDS = {25544, 20580, 48274}  # ISS, Hubble, Tiangong
MAX_ACTIVE_OBJECTS = 1000

_tle_cache: list[dict[str, Any]] = [dict(item) for item in SAMPLE_TLES]
_tle_cache_source = "bundled-demo"
_tle_cache_updated_at: str | None = None
# Keep telemetry fully usable before NOAA has responded; background refreshes
# replace this neutral fallback as soon as a valid planetary index is fetched.
_kp_cache: float | None = 2.0
_kp_source = "fallback"


def _orbit_type(line2: str) -> str:
    try:
        mean_motion = float(line2[52:63])
    except (ValueError, IndexError):
        return "LEO"
    if 0.8 <= mean_motion <= 1.2:
        return "GEO"
    if mean_motion < 6.0:
        return "MEO"
    return "LEO"


def parse_tle_text(text: str) -> list[dict[str, Any]]:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    objects: list[dict[str, Any]] = []
    index = 0
    while index + 2 < len(lines):
        name, line1, line2 = lines[index:index + 3]
        if line1.startswith("1 ") and line2.startswith("2 "):
            try:
                norad_id = int(line1[2:7])
                if int(line2[2:7]) != norad_id:
                    index += 1
                    continue
                objects.append({
                    "norad_id": norad_id,
                    "name": name.removeprefix("0 "),
                    "tle_line1": line1,
                    "tle_line2": line2,
                    "orbit_type": _orbit_type(line2),
                    "tle_source": "celestrak",
                })
                index += 3
                continue
            except (ValueError, IndexError):
                pass
        index += 1
    return objects


async def refresh_tles(timeout: float = 35.0) -> list[dict[str, Any]]:
    """Fetch up to 1,000 real active-satellite TLEs from one CelesTrak feed."""
    global _tle_cache, _tle_cache_source, _tle_cache_updated_at
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            response = await client.get(CELESTRAK_ACTIVE_URL)
            response.raise_for_status()
        active_objects = parse_tle_text(response.text)
        if not active_objects:
            raise ValueError("CelesTrak active catalog contained no parseable TLEs")
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("CelesTrak active catalog unavailable; retaining cached catalog: %s", exc)
        if _tle_cache_source == "celestrak":
            _tle_cache_source = "celestrak-stale"
        return [dict(item) for item in _tle_cache]

    unique_by_id: dict[int, dict[str, Any]] = {}
    for item in active_objects:
        unique_by_id.setdefault(item["norad_id"], item)
    objects = list(unique_by_id.values())

    # Preserve key objects even if they occur after the first 1,000 entries.
    selected = [item for item in objects if item["norad_id"] in KEY_OBJECT_IDS][:MAX_ACTIVE_OBJECTS]
    selected_ids = {item["norad_id"] for item in selected}
    for item in objects:
        if item["norad_id"] in selected_ids:
            continue
        selected.append(item)
        selected_ids.add(item["norad_id"])
        if len(selected) >= MAX_ACTIVE_OBJECTS:
            break

    _tle_cache = selected
    _tle_cache_source = "celestrak"
    _tle_cache_updated_at = datetime.now(timezone.utc).isoformat()
    logger.info("Loaded %d unique active CelesTrak objects (limit %d)", len(_tle_cache), MAX_ACTIVE_OBJECTS)
    return [dict(item) for item in _tle_cache]


def get_cached_tles() -> list[dict[str, Any]]:
    return [dict(item) for item in _tle_cache]


def get_tle_cache_info() -> dict[str, Any]:
    return {"source": _tle_cache_source, "updated_at": _tle_cache_updated_at,
            "catalog_limit": MAX_ACTIVE_OBJECTS}


def load_persisted_catalog(tles: list[dict[str, Any]], updated_at: datetime | None = None) -> None:
    """Warm the in-memory cache with a previously fetched live catalog."""
    global _tle_cache, _tle_cache_source, _tle_cache_updated_at
    if not tles:
        return
    _tle_cache = [dict(item) for item in tles[:MAX_ACTIVE_OBJECTS]]
    _tle_cache_source = "celestrak-stale"
    _tle_cache_updated_at = updated_at.isoformat() if updated_at else None


async def refresh_noaa_kp(timeout: float = 3.0) -> float:
    """Fetch the latest available planetary Kp row from NOAA SWPC."""
    global _kp_cache, _kp_source
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            response = await client.get(NOAA_KP_URL)
            response.raise_for_status()
        rows = response.json()
        if isinstance(rows, list):
            for row in reversed(rows[1:]):  # Row zero contains field names.
                try:
                    value = float(row[1])
                    if 0.0 <= value <= 9.0:
                        _kp_cache = value
                        _kp_source = "noaa"
                        return value
                except (IndexError, TypeError, ValueError):
                    continue
        raise ValueError("NOAA Kp response contained no valid index")
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("NOAA planetary K-index unavailable; retaining cached value: %s", exc)
        if _kp_source == "noaa":
            _kp_source = "noaa-stale"
        if _kp_cache is None:
            _kp_cache = 2.0
        return _kp_cache


def get_cached_kp() -> float | None:
    return _kp_cache


def get_kp_source() -> str:
    return _kp_source


async def get_current_kp() -> float:
    if _kp_cache is None:
        return 2.0
    return _kp_cache
