import asyncio

from app import main


def test_concurrent_clients_reuse_recent_telemetry(monkeypatch) -> None:
    calls = 0

    def propagate(_tles: list) -> dict:
        nonlocal calls
        calls += 1
        return {
            "timestamp": "2026-01-01T00:00:00+00:00",
            "satellites": [{"tle_source": "bundled-demo"}],
            "conjunctions": [],
        }

    async def get_kp() -> float:
        return 2.0

    monkeypatch.setattr(main, "get_cached_tles", lambda: [])
    monkeypatch.setattr(main, "get_tle_cache_info", lambda: {"source": "bundled-demo", "updated_at": None, "catalog_limit": 1000})
    monkeypatch.setattr(main, "get_kp_source", lambda: "fallback")
    monkeypatch.setattr(main, "get_current_kp", get_kp)
    monkeypatch.setattr(main, "propagate_and_screen", propagate)
    monkeypatch.setattr(main, "_telemetry_cache", None)
    monkeypatch.setattr(main, "_telemetry_cache_key", None)
    monkeypatch.setattr(main, "_telemetry_cache_at", 0.0)

    async def fetch_twice() -> tuple[dict, dict]:
        first = await main._telemetry_payload()
        second = await main._telemetry_payload()
        return first, second

    first, second = asyncio.run(fetch_twice())

    assert calls == 1
    assert first is second
    assert first["data_source"] == "demo"
