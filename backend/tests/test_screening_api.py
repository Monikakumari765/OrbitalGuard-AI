import asyncio

import httpx

from app import main
from app.physics.propagator import SAMPLE_TLES


def test_screening_route_returns_catalog_provenance(monkeypatch) -> None:
    monkeypatch.setitem(
        main.app.dependency_overrides,
        main._authenticated_user,
        lambda: main.models.User(id=1, email="operator@example.com", hashed_password="unused"),
    )
    monkeypatch.setattr(main, "get_cached_tles", lambda: [SAMPLE_TLES[5], SAMPLE_TLES[6]])
    monkeypatch.setattr(
        main,
        "get_tle_cache_info",
        lambda: {"source": "bundled-demo", "updated_at": None, "catalog_limit": 1000},
    )
    monkeypatch.setattr(main, "_screening_cache", None)
    monkeypatch.setattr(main, "_screening_cache_key", None)
    monkeypatch.setattr(main, "_screening_cache_at", 0.0)
    monkeypatch.setattr(main, "_screening_task", None)
    monkeypatch.setattr(main, "_screening_error", None)
    monkeypatch.setattr(main, "_screening_retry_after", 0.0)

    async def request_until_ready() -> dict:
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            for _ in range(100):
                response = await client.get("/api/screening")
                assert response.status_code == 200
                snapshot = response.json()
                if snapshot["status"] == "ready":
                    return snapshot
                await asyncio.sleep(0.02)
        raise AssertionError("Screening did not finish within two seconds")

    snapshot = asyncio.run(request_until_ready())

    assert snapshot["data_source"] == "bundled-demo"
    assert snapshot["objects_screened"] == 2
    assert snapshot["step_seconds"] == 60
    assert all(event["assessment"] == "GEOMETRIC_SCREENING_ONLY" for event in snapshot["events"])
