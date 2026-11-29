"""Relational entities used by the OrbitalGuard API."""
from datetime import datetime, timezone

from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def _utcnow_naive() -> datetime:
    """Return UTC in the naive form expected by the existing DateTime columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow_naive)
    watchlist: Mapped[list["Watchlist"]] = relationship(back_populates="user", cascade="all, delete-orphan")


class Satellite(Base):
    __tablename__ = "satellites"

    norad_id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    tle_line1: Mapped[str] = mapped_column(String(80), nullable=False)
    tle_line2: Mapped[str] = mapped_column(String(80), nullable=False)
    tle_source: Mapped[str] = mapped_column(String(32), nullable=False, default="unknown")
    orbit_type: Mapped[str] = mapped_column(String(40), nullable=False, default="LEO")
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow_naive, onupdate=_utcnow_naive)


class Watchlist(Base):
    __tablename__ = "watchlists"
    __table_args__ = (UniqueConstraint("user_id", "norad_id", name="uq_watchlist_user_satellite"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    norad_id: Mapped[int] = mapped_column(ForeignKey("satellites.norad_id", ondelete="CASCADE"), nullable=False, index=True)
    alert_threshold_km: Mapped[float] = mapped_column(Float, nullable=False, default=10.0)
    user: Mapped["User"] = relationship(back_populates="watchlist")
    satellite: Mapped["Satellite"] = relationship()


class ConjunctionAlert(Base):
    __tablename__ = "conjunction_alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    sat1_name: Mapped[str] = mapped_column(String(160), nullable=False)
    sat2_name: Mapped[str] = mapped_column(String(160), nullable=False)
    miss_distance_km: Mapped[float] = mapped_column(Float, nullable=False)
    relative_velocity_kms: Mapped[float] = mapped_column(Float, nullable=False)
    collision_probability: Mapped[float] = mapped_column(Float, nullable=False)
    recommended_dv_ms: Mapped[float] = mapped_column(Float, nullable=False)
    detected_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=_utcnow_naive, index=True)
