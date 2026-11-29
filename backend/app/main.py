"""FastAPI application for OrbitalGuard's satellite digital twin."""
from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from time import monotonic

import jwt
from fastapi import Depends, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import models
from .ai.risk_model import classify_proximity_pair
from .database import Base, SessionLocal, engine, get_db
from .physics.propagator import SAMPLE_TLES, propagate_and_screen
from .physics.conjunction_screen import screen_future_approaches
from .physics.tle_fetcher import (
    get_cached_tles,
    get_current_kp,
    get_kp_source,
    get_tle_cache_info,
    load_persisted_catalog,
    refresh_noaa_kp,
    refresh_tles,
)

JWT_SECRET = os.getenv("JWT_SECRET", "local-development-secret-change-me")
JWT_ALGORITHM = "HS256"
TOKEN_MINUTES = int(os.getenv("ACCESS_TOKEN_MINUTES", "60"))
bearer_scheme = HTTPBearer(auto_error=False)
pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")
logger = logging.getLogger(__name__)
if os.getenv("ENVIRONMENT", "").lower() in {"production", "prod"} and JWT_SECRET == "local-development-secret-change-me":
    raise RuntimeError("JWT_SECRET must be configured in production")
_feed_tasks: list[asyncio.Task] = []
_screening_task: asyncio.Task | None = None
_screening_cache: dict | None = None
_screening_cache_key: tuple | None = None
_screening_cache_at = 0.0
_screening_error: str | None = None
_screening_retry_after = 0.0
_telemetry_cache: dict | None = None
_telemetry_cache_key: tuple | None = None
_telemetry_cache_at = 0.0
_telemetry_lock = asyncio.Lock()
TELEMETRY_CACHE_SECONDS = 2.5
SCREENING_HORIZON_HOURS = 24.0
SCREENING_STEP_SECONDS = 60
SCREENING_THRESHOLD_KM = 50.0
SCREENING_REFRESH_SECONDS = 30 * 60
PUBLIC_PREVIEW_OBJECTS = 12

class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        value = value.strip().lower()
        if value.count("@") != 1 or "." not in value.rsplit("@", 1)[-1]:
            raise ValueError("A valid email address is required")
        return value


class WatchlistCreate(BaseModel):
    alert_threshold_km: float = Field(default=10.0, gt=0, le=10000)


def _token(user: models.User) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({"sub": str(user.id), "email": user.email, "iat": now,
                       "exp": now + timedelta(minutes=TOKEN_MINUTES)}, JWT_SECRET, algorithm=JWT_ALGORITHM)


def _authenticated_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> models.User:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Authentication required", headers={"WWW-Authenticate": "Bearer"})
    try:
        claims = jwt.decode(credentials.credentials, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(claims["sub"])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid or expired token", headers={"WWW-Authenticate": "Bearer"})
    user = db.get(models.User, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token", headers={"WWW-Authenticate": "Bearer"})
    return user


def _user_from_token(token: str, db: Session) -> models.User | None:
    try:
        claims = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(claims["sub"])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError):
        return None
    return db.get(models.User, user_id)


def _require_user_id(user_id: int, current_user: models.User) -> None:
    if current_user.id != user_id:
        raise HTTPException(status_code=403, detail="You cannot access another operator's watchlist")


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    await asyncio.to_thread(initialize_database)
    await start_space_weather_feeds()
    try:
        yield
    finally:
        await stop_space_weather_feeds()


app = FastAPI(title="OrbitalGuard AI", version="1.0.0",
              description="Satellite collision and space weather digital twin", lifespan=lifespan)
allowed_origins = [origin.strip() for origin in os.getenv("CORS_ORIGINS", "*").split(",") if origin.strip()]
app.add_middleware(CORSMiddleware, allow_origins=allowed_origins, allow_credentials=False,
                   allow_methods=["*"], allow_headers=["*"])


def initialize_database() -> None:
    Base.metadata.create_all(bind=engine)
    satellite_columns = {column["name"] for column in inspect(engine).get_columns("satellites")}
    if "tle_source" not in satellite_columns:
        with engine.begin() as connection:
            connection.execute(text(
                "ALTER TABLE satellites ADD COLUMN tle_source VARCHAR(32) NOT NULL DEFAULT 'unknown'"
            ))
    db = next(get_db())
    try:
        for tle in SAMPLE_TLES:
            existing = db.get(models.Satellite, tle["norad_id"])
            if existing is None:
                db.add(models.Satellite(**tle))

        db.commit()
        saved_live_tles = db.query(models.Satellite).filter(
            models.Satellite.tle_source == "celestrak"
        ).order_by(models.Satellite.norad_id).limit(1000).all()
        if saved_live_tles:
            most_recent_update = max(item.updated_at for item in saved_live_tles)
            load_persisted_catalog([{
                "norad_id": item.norad_id,
                "name": item.name,
                "tle_line1": item.tle_line1,
                "tle_line2": item.tle_line2,
                "orbit_type": item.orbit_type,
                "tle_source": item.tle_source,
            } for item in saved_live_tles], most_recent_update)
    finally:
        db.close()



def _save_satellite_catalog(tles: list[dict]) -> None:
    db = SessionLocal()
    try:
        for tle in tles:
            satellite = db.get(models.Satellite, tle["norad_id"])
            if satellite is None:
                db.add(models.Satellite(**tle))
            else:
                satellite.name = tle["name"]
                satellite.tle_line1 = tle["tle_line1"]
                satellite.tle_line2 = tle["tle_line2"]
                satellite.orbit_type = tle.get("orbit_type", "LEO")
                satellite.tle_source = tle.get("tle_source", "unknown")
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Could not persist refreshed satellite catalog")
    finally:
        db.close()


async def _refresh_satellite_catalog() -> None:
    # Refresh functions are only called from background tasks. A strict outer
    # deadline protects the server even if DNS/connect/read stalls upstream.
    tles = await asyncio.wait_for(refresh_tles(timeout=35.0), timeout=40.0)
    await asyncio.to_thread(_save_satellite_catalog, tles)


async def _tle_refresh_loop() -> None:
    while True:
        try:
            await _refresh_satellite_catalog()
        except Exception:
            logger.exception("Background CelesTrak refresh failed")
        await asyncio.sleep(2 * 60 * 60)


async def _kp_refresh_loop() -> None:
    while True:
        try:
            await asyncio.wait_for(refresh_noaa_kp(timeout=3.0), timeout=3.0)
        except Exception:
            logger.exception("Background NOAA Kp refresh failed")
        await asyncio.sleep(5 * 60)


async def start_space_weather_feeds() -> None:
    # The fetcher module already has all 24 bundled TLEs and a neutral Kp value
    # in memory. Never make app readiness depend on CelesTrak or NOAA latency.
    _feed_tasks.extend([
        asyncio.create_task(_tle_refresh_loop(), name="celestrak-tle-refresh"),
        asyncio.create_task(_kp_refresh_loop(), name="noaa-kp-refresh"),
    ])


async def stop_space_weather_feeds() -> None:
    global _screening_task
    if _screening_task is not None and not _screening_task.done():
        _screening_task.cancel()
        await asyncio.gather(_screening_task, return_exceptions=True)
    _screening_task = None
    for task in _feed_tasks:
        task.cancel()
    if _feed_tasks:
        await asyncio.gather(*_feed_tasks, return_exceptions=True)
    _feed_tasks.clear()


@app.get("/")
def health_check() -> dict:
    return {"status": "ok", "service": "OrbitalGuard AI", "timestamp": datetime.now(timezone.utc).isoformat()}


@app.post("/api/auth/register", status_code=201)
def register(payload: Credentials, db: Session = Depends(get_db)) -> dict:
    email = payload.email.lower()
    if db.query(models.User).filter(models.User.email == email).first():
        raise HTTPException(status_code=409, detail="Email is already registered")
    user = models.User(email=email, hashed_password=pwd_context.hash(payload.password))
    db.add(user)
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Email is already registered")
    return {"access_token": _token(user), "token_type": "bearer", "user": {"id": user.id, "email": user.email}}


@app.post("/api/auth/login")
def login(payload: Credentials, db: Session = Depends(get_db)) -> dict:
    user = db.query(models.User).filter(models.User.email == payload.email.lower()).first()
    if not user or not pwd_context.verify(payload.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return {"access_token": _token(user), "token_type": "bearer", "user": {"id": user.id, "email": user.email}}


async def _telemetry_payload(kp_storm_index: float | None = None, tles: list[dict] | None = None) -> dict:
    global _telemetry_cache, _telemetry_cache_key, _telemetry_cache_at
    operator_override = kp_storm_index is not None
    if tles is None:
        tles = get_cached_tles()
    if kp_storm_index is None:
        kp_storm_index = await get_current_kp()
    catalog_info = get_tle_cache_info()
    kp_source = "operator-override" if operator_override else get_kp_source()
    cache_key = (catalog_info["source"], catalog_info["updated_at"], len(tles), kp_storm_index, kp_source)
    if _telemetry_cache is not None and _telemetry_cache_key == cache_key and monotonic() - _telemetry_cache_at < TELEMETRY_CACHE_SECONDS:
        return _telemetry_cache
    async with _telemetry_lock:
        if _telemetry_cache is not None and _telemetry_cache_key == cache_key and monotonic() - _telemetry_cache_at < TELEMETRY_CACHE_SECONDS:
            return _telemetry_cache
        result = await asyncio.to_thread(propagate_and_screen, tles)
        sources = {state["tle_source"] for state in result["satellites"]}
        result["data_source"] = (
            "unavailable" if not sources else
            "demo" if catalog_info["source"] == "bundled-demo" else
            "stale" if catalog_info["source"] == "celestrak-stale" else
            "live" if sources == {"celestrak"} else "mixed/unknown"
        )
        result["catalog_count"] = len(tles)
        result["catalog_limit"] = catalog_info["catalog_limit"]
        result["catalog_updated_at"] = catalog_info["updated_at"]
        result["measurement"] = "single-epoch position snapshot; not a future conjunction prediction"
        result["close_approaches"] = [classify_proximity_pair(pair, kp_storm_index) for pair in result.pop("conjunctions")]
        result["kp_storm_index"] = kp_storm_index
        result["kp_index"] = kp_storm_index
        result["kp_data_source"] = kp_source
        _telemetry_cache = result
        _telemetry_cache_key = cache_key
        _telemetry_cache_at = monotonic()
        return result


@app.get("/api/telemetry")
async def telemetry(kp_storm_index: float | None = None, kp_index: float | None = None,
                    current_user: models.User = Depends(_authenticated_user)) -> dict:
    override = kp_storm_index if kp_storm_index is not None else kp_index
    if override is not None and not 0 <= override <= 9:
        raise HTTPException(status_code=422, detail="kp_storm_index must be between 0 and 9")
    return await _telemetry_payload(override, get_cached_tles())


@app.get("/api/preview/telemetry")
async def preview_telemetry() -> dict:
    """Expose a small, read-only sample for visitors who are not signed in."""
    payload = await _telemetry_payload(tles=get_cached_tles())
    return {
        **payload,
        "satellites": payload["satellites"][:PUBLIC_PREVIEW_OBJECTS],
        "close_approaches": [],
        "catalog_count": min(len(payload["satellites"]), PUBLIC_PREVIEW_OBJECTS),
        "catalog_limit": PUBLIC_PREVIEW_OBJECTS,
        "preview_only": True,
    }


@app.get("/api/alerts")
def get_alert_history() -> list[dict]:
    """Return no alerts until actual encounter prediction data is available.

    Existing rows were generated from unvalidated single-epoch snapshots and
    cannot safely be represented as conjunction alerts or collision odds.
    They remain in storage for manual review but are excluded from this API.
    """
    return []


async def _refresh_screening_catalog(cache_key: tuple) -> None:
    global _screening_cache, _screening_cache_key, _screening_cache_at, _screening_error, _screening_retry_after
    try:
        result = await asyncio.to_thread(
            screen_future_approaches,
            get_cached_tles(),
            horizon_hours=SCREENING_HORIZON_HOURS,
            step_seconds=SCREENING_STEP_SECONDS,
            threshold_km=SCREENING_THRESHOLD_KM,
        )
        catalog_info = get_tle_cache_info()
        result["data_source"] = catalog_info["source"]
        result["catalog_updated_at"] = catalog_info["updated_at"]
        result["generated_at"] = datetime.now(timezone.utc).isoformat()
        _screening_cache = result
        _screening_cache_key = cache_key
        _screening_cache_at = monotonic()
        _screening_error = None
        _screening_retry_after = 0.0
    except Exception as exc:
        _screening_error = str(exc)
        _screening_retry_after = monotonic() + 60
        logger.exception("Future orbital screening failed")


@app.get("/api/screening")
async def future_screening(current_user: models.User = Depends(_authenticated_user)) -> dict:
    """Return a cached 24-hour geometric screen and refresh it in the background."""
    global _screening_task
    catalog_info = get_tle_cache_info()
    tles = get_cached_tles()
    cache_key = (catalog_info["source"], catalog_info["updated_at"], len(tles))
    expired = monotonic() - _screening_cache_at >= SCREENING_REFRESH_SECONDS
    if (_screening_cache is None or _screening_cache_key != cache_key or expired) and monotonic() >= _screening_retry_after and (
        _screening_task is None or _screening_task.done()
    ):
        _screening_task = asyncio.create_task(_refresh_screening_catalog(cache_key), name="future-conjunction-screen")

    if _screening_cache is not None:
        return {**_screening_cache, "refreshing": _screening_task is not None and not _screening_task.done()}
    return {
        "status": "computing" if _screening_task is not None and not _screening_task.done() else "unavailable",
        "refreshing": _screening_task is not None and not _screening_task.done(),
        "error": _screening_error,
        "horizon_hours": SCREENING_HORIZON_HOURS,
        "step_seconds": SCREENING_STEP_SECONDS,
        "threshold_km": SCREENING_THRESHOLD_KM,
        "objects_screened": 0,
        "candidate_pairs": 0,
        "events": [],
    }


@app.get("/api/watchlist/{user_id}")
def get_watchlist(user_id: int, db: Session = Depends(get_db),
                  current_user: models.User = Depends(_authenticated_user)) -> list[dict]:
    _require_user_id(user_id, current_user)
    entries = db.query(models.Watchlist).filter(models.Watchlist.user_id == user_id).all()
    return [{"id": item.id, "user_id": item.user_id, "norad_id": item.norad_id,
             "name": item.satellite.name if item.satellite else None,
             "alert_threshold_km": item.alert_threshold_km} for item in entries]


@app.post("/api/watchlist/{user_id}/{norad_id}", status_code=201)
def add_watchlist(user_id: int, norad_id: int, payload: WatchlistCreate = WatchlistCreate(),
                  db: Session = Depends(get_db), current_user: models.User = Depends(_authenticated_user)) -> dict:
    _require_user_id(user_id, current_user)
    satellite = db.get(models.Satellite, norad_id)
    if satellite is None:
        raise HTTPException(status_code=404, detail="Satellite not found")
    entry = db.query(models.Watchlist).filter_by(user_id=user_id, norad_id=norad_id).first()
    if entry:
        entry.alert_threshold_km = payload.alert_threshold_km
    else:
        entry = models.Watchlist(user_id=user_id, norad_id=norad_id,
                                 alert_threshold_km=payload.alert_threshold_km)
        db.add(entry)
    db.commit()
    db.refresh(entry)
    return {"id": entry.id, "user_id": entry.user_id, "norad_id": entry.norad_id,
            "name": satellite.name, "alert_threshold_km": entry.alert_threshold_km}


@app.delete("/api/watchlist/{user_id}/{norad_id}")
def remove_watchlist(user_id: int, norad_id: int, db: Session = Depends(get_db),
                     current_user: models.User = Depends(_authenticated_user)) -> dict:
    _require_user_id(user_id, current_user)
    entries = db.query(models.Watchlist).filter(
        models.Watchlist.user_id == user_id,
        models.Watchlist.norad_id == norad_id,
    ).all()
    for entry in entries:
        db.delete(entry)
    db.commit()
    return {"message": "Removed from watchlist", "norad_id": norad_id}


@app.websocket("/ws/telemetry")
async def telemetry_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        try:
            auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
            token = auth_message.get("token") if isinstance(auth_message, dict) else None
            with SessionLocal() as db:
                user = _user_from_token(token, db) if isinstance(token, str) else None
            if user is None:
                await websocket.close(code=4401, reason="Authentication required")
                return
        except (asyncio.TimeoutError, ValueError, TypeError):
            await websocket.close(code=4401, reason="Authentication required")
            return
        # Fetch elements once per connection, then propagate them at a steady
        # two-second cadence without blocking on a remote feed each iteration.
        while True:
            try:
                payload = await _telemetry_payload(tles=get_cached_tles())
                await websocket.send_json(payload)
            except Exception as exc:
                # Keep the stream alive on transient feed/model failures.
                await websocket.send_json({"type": "error", "detail": str(exc)})
            await asyncio.sleep(2)
    except WebSocketDisconnect:
        return
