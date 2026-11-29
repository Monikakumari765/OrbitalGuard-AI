"""Conservative interpretation of instantaneous orbital separation.

Two TLE state vectors at one epoch are not enough to calculate a collision
probability or recommend a maneuver. Those estimates require an encounter
prediction and orbit uncertainty/covariance data, which this demo does not
have. Keep the compatibility fields but report them as unavailable.
"""
from __future__ import annotations

import math


def classify_proximity(separation_km: float, relative_velocity_kms: float,
                       altitude_km: float, kp_storm_index: float = 2.0) -> dict[str, float | str | None]:
    """Return current proximity classification without inventing probabilities."""
    values = (separation_km, relative_velocity_kms, altitude_km, kp_storm_index)
    if not all(math.isfinite(value) for value in values):
        raise ValueError("Screening values must be finite numbers")
    if separation_km < 0 or relative_velocity_kms < 0 or altitude_km < -100 or not 0 <= kp_storm_index <= 9:
        raise ValueError("Screening values are outside their valid ranges")

    proximity = "HIGH" if separation_km <= 1.0 else "MODERATE" if separation_km <= 10.0 else "LOW"
    return {
        "proximity_level": proximity,
        "collision_probability_pct": None,
        "recommended_dv_ms": None,
    }


def classify_proximity_pair(conjunction: dict, kp_storm_index: float = 2.0) -> dict:
    """Annotate a current-position pair; this is not a conjunction forecast."""
    result = dict(conjunction)
    result.update(classify_proximity(conjunction["separation_km"], conjunction["relative_velocity_kms"],
                                     conjunction["altitude_km"], kp_storm_index))
    result["assessment"] = "PROXIMITY_ONLY_SINGLE_EPOCH"
    return result
