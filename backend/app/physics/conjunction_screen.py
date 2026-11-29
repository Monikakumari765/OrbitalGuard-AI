"""Time-window close-approach screening using SGP4 TLE propagation.

This produces geometric screening candidates only. It does not calculate a
collision probability because TLE covariance and a validated encounter model
are not available in this project.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from math import ceil
from typing import Any, Iterable

import numpy as np
from scipy.optimize import minimize_scalar
from scipy.spatial import cKDTree
from sgp4.api import Satrec, jday

EARTH_SCREENING_THRESHOLD_KM = 50.0
MAX_RELATIVE_SPEED_KMS = 30.0


def _julian_date(epoch: datetime, offset_seconds: float) -> tuple[float, float]:
    instant = epoch + timedelta(seconds=offset_seconds)
    return jday(
        instant.year, instant.month, instant.day, instant.hour, instant.minute,
        instant.second + instant.microsecond / 1_000_000,
    )


def screen_future_approaches(
    tles: Iterable[Any],
    *,
    horizon_hours: float = 24.0,
    step_seconds: int = 60,
    threshold_km: float = EARTH_SCREENING_THRESHOLD_KM,
    epoch: datetime | None = None,
) -> dict[str, Any]:
    """Find pairwise minimum separation within a sampled future time window.

    A spatial tree finds broad-phase candidates at each sample. Each candidate
    minimum is then refined between adjacent samples with bounded minimization.
    The sample interval is included in the response because it limits broad-
    phase detection accuracy, even though the reported TCA is refined.
    """
    if not 0 < horizon_hours <= 168:
        raise ValueError("horizon_hours must be between 0 and 168")
    if not 1 <= step_seconds <= 3600:
        raise ValueError("step_seconds must be between 1 and 3600")
    if threshold_km <= 0:
        raise ValueError("threshold_km must be positive")

    start = epoch or datetime.now(timezone.utc)
    if start.tzinfo is None:
        raise ValueError("epoch must include a timezone")
    start = start.astimezone(timezone.utc)
    duration_seconds = horizon_hours * 3600

    objects: list[tuple[Satrec, dict[str, Any]]] = []
    seen_ids: set[int] = set()
    for tle in tles:
        try:
            norad_id = int(tle["norad_id"] if isinstance(tle, dict) else tle.norad_id)
            line1 = tle["tle_line1"] if isinstance(tle, dict) else tle.tle_line1
            line2 = tle["tle_line2"] if isinstance(tle, dict) else tle.tle_line2
            name = tle.get("name", f"NORAD {norad_id}") if isinstance(tle, dict) else getattr(tle, "name", f"NORAD {norad_id}")
            if norad_id in seen_ids or not line1 or not line2:
                continue
            seen_ids.add(norad_id)
            objects.append((Satrec.twoline2rv(line1, line2), {"norad_id": norad_id, "name": str(name)}))
        except (AttributeError, KeyError, TypeError, ValueError):
            continue

    if len(objects) < 2:
        return {
            "status": "ready", "epoch": start.isoformat(), "horizon_hours": horizon_hours,
            "step_seconds": step_seconds, "threshold_km": threshold_km,
            "objects_screened": len(objects), "candidate_pairs": 0, "events": [],
        }

    # A pair whose true minimum is inside the screening radius can be up to
    # half a sample interval away at the nearest sample. Use a conservative
    # speed bound for broad-phase discovery, then refine exact candidate TCA.
    candidate_radius = threshold_km + MAX_RELATIVE_SPEED_KMS * step_seconds / 2
    best_samples: dict[tuple[int, int], tuple[float, float]] = {}
    steps = ceil(duration_seconds / step_seconds)

    for step_index in range(steps + 1):
        offset = min(float(step_index * step_seconds), duration_seconds)
        jd, fraction = _julian_date(start, offset)
        positions: list[tuple[float, float, float] | None] = []
        for satellite, _metadata in objects:
            error, position, _velocity = satellite.sgp4(jd, fraction)
            positions.append(tuple(map(float, position)) if error == 0 else None)

        valid_indices = [index for index, position in enumerate(positions) if position is not None]
        if len(valid_indices) < 2:
            continue
        points = np.asarray([positions[index] for index in valid_indices], dtype=float)
        for local_first, local_second in cKDTree(points).query_pairs(r=candidate_radius):
            first, second = valid_indices[local_first], valid_indices[local_second]
            if objects[first][1]["norad_id"] == objects[second][1]["norad_id"]:
                continue
            distance = float(np.linalg.norm(points[local_first] - points[local_second]))
            key = (min(first, second), max(first, second))
            previous = best_samples.get(key)
            if previous is None or distance < previous[0]:
                best_samples[key] = (distance, offset)

    events: list[dict[str, Any]] = []
    for (first, second), (sample_distance, sample_offset) in best_samples.items():
        lower = max(0.0, sample_offset - step_seconds)
        upper = min(duration_seconds, sample_offset + step_seconds)

        def relative_state(offset: float) -> tuple[float, float, float]:
            jd, fraction = _julian_date(start, offset)
            first_error, first_position, first_velocity = objects[first][0].sgp4(jd, fraction)
            second_error, second_position, second_velocity = objects[second][0].sgp4(jd, fraction)
            if first_error or second_error:
                return float("inf"), 0.0, 0.0
            separation = float(np.linalg.norm(np.asarray(first_position) - np.asarray(second_position)))
            relative_speed = float(np.linalg.norm(np.asarray(first_velocity) - np.asarray(second_velocity)))
            return separation, relative_speed, offset

        if upper - lower > 0.1:
            optimum = minimize_scalar(
                lambda seconds: relative_state(float(seconds))[0],
                bounds=(lower, upper), method="bounded", options={"xatol": 0.05},
            )
            refined = relative_state(float(optimum.x))
        else:
            refined = relative_state(sample_offset)
        # Compare interval endpoints too; bounded minimization excludes them.
        refined = min(refined, relative_state(lower), relative_state(upper), key=lambda state: state[0])
        miss_distance, relative_speed, tca_offset = refined
        if miss_distance > threshold_km:
            continue
        events.append({
            "sat1_norad_id": objects[first][1]["norad_id"],
            "sat1_name": objects[first][1]["name"],
            "sat2_norad_id": objects[second][1]["norad_id"],
            "sat2_name": objects[second][1]["name"],
            "tca": (start + timedelta(seconds=tca_offset)).isoformat(),
            "miss_distance_km": miss_distance,
            "relative_velocity_kms": relative_speed,
            "assessment": "GEOMETRIC_SCREENING_ONLY",
        })

    events.sort(key=lambda event: (event["tca"], event["miss_distance_km"]))
    return {
        "status": "ready", "epoch": start.isoformat(), "horizon_hours": horizon_hours,
        "step_seconds": step_seconds, "threshold_km": threshold_km,
        "objects_screened": len(objects), "candidate_pairs": len(best_samples), "events": events,
    }
