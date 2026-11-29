from datetime import datetime, timezone

import pytest

from app.ai.risk_model import classify_proximity
from app.physics.conjunction_screen import screen_future_approaches
from app.physics.propagator import SAMPLE_TLES


def test_screen_refines_pair_minimum_without_probability_claims() -> None:
    first = SAMPLE_TLES[5]
    second = SAMPLE_TLES[6]

    result = screen_future_approaches(
        [first, second], horizon_hours=0.1, step_seconds=30,
        threshold_km=1, epoch=datetime.now(timezone.utc),
    )

    assert result["status"] == "ready"
    assert result["objects_screened"] == 2
    assert result["candidate_pairs"] == 1
    assert len(result["events"]) == 1
    event = result["events"][0]
    assert event["miss_distance_km"] < 1
    assert event["assessment"] == "GEOMETRIC_SCREENING_ONLY"
    assert "collision_probability_pct" not in event


def test_screen_deduplicates_catalog_ids() -> None:
    result = screen_future_approaches(
        [SAMPLE_TLES[0], SAMPLE_TLES[0]], horizon_hours=0.1,
        step_seconds=60, epoch=datetime.now(timezone.utc),
    )

    assert result["objects_screened"] == 1
    assert result["events"] == []


@pytest.mark.parametrize(
    "kwargs",
    [
        {"horizon_hours": 0},
        {"horizon_hours": 169},
        {"step_seconds": 0},
        {"threshold_km": 0},
    ],
)
def test_screen_rejects_invalid_parameters(kwargs: dict) -> None:
    with pytest.raises(ValueError):
        screen_future_approaches([], epoch=datetime.now(timezone.utc), **kwargs)


def test_proximity_has_no_unfounded_collision_probability() -> None:
    result = classify_proximity(0.5, 7.5, 400, kp_storm_index=2)

    assert result["proximity_level"] == "HIGH"
    assert result["collision_probability_pct"] is None
    assert result["recommended_dv_ms"] is None
