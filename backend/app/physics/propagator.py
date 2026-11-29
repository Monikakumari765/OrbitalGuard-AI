"""SGP4 propagation and spatial screening of satellite states.

Positions are TEME/ECI-like SGP4 output in kilometres; altitude is relative to
the WGS-84 equatorial radius and is an approximate geocentric altitude.
"""
from __future__ import annotations

from datetime import datetime, timezone
from math import sqrt
from time import monotonic
from typing import Any, Iterable

import httpx
import numpy as np
from scipy.spatial import cKDTree
from sgp4.api import Satrec, jday

EARTH_RADIUS_KM = 6378.137
COLOCATED_STATE_DISTANCE_KM = 0.01
COLOCATED_STATE_RELATIVE_SPEED_KMS = 0.001
CELESTRAK_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle"

def _tle_checksum(line: str) -> str:
    body = line[:68].ljust(68)
    checksum = sum(int(char) if char.isdigit() else 1 if char == "-" else 0 for char in body) % 10
    return body + str(checksum)


def _make_sample_tle(norad_id: int, name: str, inclination: float, raan: float,
                     eccentricity: float, arg_perigee: float, mean_anomaly: float,
                     mean_motion: float, orbit_type: str = "LEO", bstar: str = "10000-3") -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    day_fraction = round((now.hour * 3600 + now.minute * 60 + now.second) / 86400 * 100_000_000)
    epoch = f"{now.year % 100:02d}{now.timetuple().tm_yday:03d}.{day_fraction:08d}"
    intl = f"26{(norad_id % 365) + 1:03d}A"
    line1 = _tle_checksum(f"1 {norad_id:05d}U {intl:<8} {epoch}  .00001000  00000+0  {bstar} 0  999")
    line2 = _tle_checksum(
        f"2 {norad_id:05d} {inclination:8.4f} {raan:8.4f} {int(eccentricity * 10_000_000):07d} "
        f"{arg_perigee:8.4f} {mean_anomaly:8.4f} {mean_motion:11.8f}{(norad_id % 99999):5d}"
    )
    return {"norad_id": norad_id, "name": name, "tle_line1": line1, "tle_line2": line2,
            "orbit_type": orbit_type, "tle_source": "bundled-demo"}


def _build_sample_tles() -> list[dict[str, Any]]:
    # Fictional demo elements. The NORAD-like identifiers only keep example
    # watchlists usable; these elements do not describe the real objects.
    entries = [
        (25544, "DEMO OBJECT 25544", 51.6416, 45.0, .0005, 80.0, 30.0, 15.5, "LEO"),
        (44713, "DEMO OBJECT 44713", 53.0, 120.0, .00012, 90.0, 240.0, 15.0639, "LEO"),
        (22675, "DEMO OBJECT 22675", 74.0, 220.0, .001, 180.0, 180.0, 14.3, "LEO"),
        (20580, "DEMO OBJECT 20580", 28.47, 80.0, .00028, 60.0, 300.0, 15.092, "LEO"),
        (48274, "DEMO OBJECT 48274", 41.47, 10.0, .0005, 20.0, 340.0, 15.61, "LEO"),
        (55001, "ORBITGUARD DEMO A-1", 51.6416, 45.0, .0005, 80.0, 30.005, 15.5, "LEO"),
        (55002, "ORBITGUARD DEMO A-2", 51.6416, 45.0, .0005, 80.0, 30.010, 15.5, "LEO"),
        (55003, "ORBITGUARD DEMO B-1", 53.0, 120.0, .00012, 90.0, 270.0, 15.0639, "LEO"),
        (55004, "ORBITGUARD DEMO B-2", 53.0, 120.0, .00012, 90.0, 270.006, 15.0639, "LEO"),
        (40001, "WEATHER-1", 98.2, 35.0, .0011, 250.0, 12.0, 14.25, "LEO", "25000-4"),
        (40002, "EARTH OBSERVER-2", 97.4, 201.0, .0008, 12.0, 145.0, 14.72, "LEO", "11000-3"),
        (40003, "POLAR SCOUT", 98.7, 294.0, .002, 91.0, 221.0, 13.95, "LEO", "18000-4"),
        (40004, "CUBESAT CLUSTER-1", 51.6, 88.0, .0009, 174.0, 41.0, 15.2, "LEO"),
        (40005, "CUBESAT CLUSTER-2", 51.6, 169.0, .0014, 44.0, 198.0, 15.08, "LEO"),
        (40006, "DEBRIS TRACKER-1", 82.9, 17.0, .004, 301.0, 79.0, 13.7, "LEO", "30000-4"),
        (40007, "DEBRIS TRACKER-2", 71.0, 245.0, .006, 118.0, 9.0, 13.4, "LEO", "30000-4"),
        (40008, "NAVSTAR MEO-1", 55.0, 15.0, .01, 190.0, 205.0, 2.0056, "MEO", "10000-4"),
        (40009, "GALILEO MEO-2", 56.0, 141.0, .001, 52.0, 65.0, 1.7047, "MEO", "10000-4"),
        (40010, "GLONASS MEO-3", 64.8, 264.0, .002, 275.0, 334.0, 2.131, "MEO", "10000-4"),
        (40011, "TRANSFER ORBIT DEMO", 28.5, 310.0, .30, 178.0, 247.0, 2.15, "MEO", "10000-4"),
        (40012, "SCIENCE PLATFORM", 43.0, 66.0, .012, 209.0, 93.0, 13.2, "LEO"),
        (40013, "WEATHER RELAY", 98.1, 128.0, .0007, 78.0, 308.0, 14.1, "LEO"),
        (40014, "SMALLSAT-14", 45.0, 340.0, .003, 15.0, 270.0, 14.8, "LEO"),
        (40015, "SMALLSAT-15", 63.4, 185.0, .004, 233.0, 19.0, 13.9, "LEO"),
    ]
    return [_make_sample_tle(*entry) for entry in entries]


SAMPLE_TLES = _build_sample_tles()
# Warm the propagator cache with the bundled catalog at module import so even
# callers of this legacy loader have valid offline data before any HTTP fetch.
_TLE_CACHE: list[dict[str, Any]] | None = [dict(item) for item in SAMPLE_TLES]
_TLE_CACHE_AT = monotonic()
_TLE_CACHE_SECONDS = 900


async def load_celestrak_tles(url: str = CELESTRAK_URL, timeout: float = 3.0) -> list[dict[str, Any]]:
    """Fetch active station TLEs; fall back to bundled representative objects."""
    global _TLE_CACHE, _TLE_CACHE_AT
    if _TLE_CACHE is not None and monotonic() - _TLE_CACHE_AT < _TLE_CACHE_SECONDS:
        return [dict(item) for item in _TLE_CACHE]
    results: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            response = await client.get(url)
            response.raise_for_status()
        lines = [line.strip() for line in response.text.splitlines() if line.strip()]
        for i in range(0, len(lines) - 2, 3):
            name, line1, line2 = lines[i:i + 3]
            if line1.startswith("1 ") and line2.startswith("2 "):
                try:
                    results.append({"norad_id": int(line1[2:7]), "name": name.removeprefix("0 "), "tle_line1": line1, "tle_line2": line2, "orbit_type": "LEO"})
                except ValueError:
                    continue
    except (httpx.HTTPError, ValueError):
        results = []
    # Keep bundled objects in the live set so the demo constellation and its
    # close approaches remain present even when CelesTrak is reachable.
    by_id = {item["norad_id"]: dict(item) for item in SAMPLE_TLES}
    by_id.update({item["norad_id"]: item for item in results if item["norad_id"] not in by_id})
    _TLE_CACHE = list(by_id.values())
    _TLE_CACHE_AT = monotonic()
    return [dict(item) for item in _TLE_CACHE]


def _value(item: Any, key: str, default: Any = None) -> Any:
    return item.get(key, default) if isinstance(item, dict) else getattr(item, key, default)


def propagate_and_screen(tles: Iterable[Any], threshold_km: float = 50.0) -> dict[str, Any]:
    """Propagate to one epoch and return states plus instantaneous nearby pairs.

    Pair separation here is not a future closest approach or collision forecast.
    """
    if threshold_km <= 0:
        raise ValueError("threshold_km must be positive")
    now = datetime.now(timezone.utc)
    jd, fraction = jday(now.year, now.month, now.day, now.hour, now.minute,
                        now.second + now.microsecond / 1_000_000)
    states: list[dict[str, Any]] = []
    for tle in tles:
        try:
            line1, line2 = _value(tle, "tle_line1"), _value(tle, "tle_line2")
            if not line1 or not line2:
                continue
            sat = Satrec.twoline2rv(line1, line2)
            error, position, velocity = sat.sgp4(jd, fraction)
            if error:
                continue
            x, y, z = map(float, position)
            vx, vy, vz = map(float, velocity)
            states.append({"norad_id": _value(tle, "norad_id"), "name": _value(tle, "name", "Unknown"),
                           "x": x, "y": y, "z": z, "vx": vx, "vy": vy, "vz": vz,
                           "alt_km": sqrt(x*x + y*y + z*z) - EARTH_RADIUS_KM,
                           "orbit_type": _value(tle, "orbit_type", "LEO"),
                           "tle_source": _value(tle, "tle_source", "unknown"),
                           "tle_age_days": (jd + fraction - sat.jdsatepoch - sat.jdsatepochF)})
        except (TypeError, ValueError, OverflowError):
            continue

    pairs: list[dict[str, Any]] = []
    colocated_pairs_excluded = 0
    if len(states) > 1:
        points = np.asarray([[s["x"], s["y"], s["z"]] for s in states])
        tree = cKDTree(points)
        for first, second in sorted(tree.query_pairs(r=threshold_km)):
            a, b = states[first], states[second]
            distance = float(np.linalg.norm(points[first] - points[second]))
            dv = sqrt((a["vx"] - b["vx"])**2 + (a["vy"] - b["vy"])**2 + (a["vz"] - b["vz"])**2)
            # Station modules and duplicate catalogue records can have the
            # same TLE state. They are not independent close-approach events.
            if distance <= COLOCATED_STATE_DISTANCE_KM and dv <= COLOCATED_STATE_RELATIVE_SPEED_KMS:
                colocated_pairs_excluded += 1
                continue
            pairs.append({"sat1_name": a["name"], "sat2_name": b["name"],
                          "sat1_norad_id": a["norad_id"], "sat2_norad_id": b["norad_id"],
                          "separation_km": distance, "relative_velocity_kms": dv,
                          "altitude_km": (a["alt_km"] + b["alt_km"]) / 2})
    return {"timestamp": now.isoformat(), "satellites": states, "conjunctions": pairs,
            "colocated_pairs_excluded": colocated_pairs_excluded}
