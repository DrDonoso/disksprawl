"""Capacity projections from saved volume readings, shared by history and advance alerts."""

from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Literal

from .capacity import percent
from .db import CapacitySample
from .schemas import CapacityForecastOut, ForecastTargetOut

DAY = timedelta(days=1)
WINDOW = 30 * DAY
MIN_SPAN = 7 * DAY
MAX_DEVIATION = 0.25


def daily_readings(samples: Iterable[CapacitySample]) -> list[CapacitySample]:
    """Newest first. Check every change of volume before skipping a day's other readings."""
    days: list[CapacitySample] = []
    filesystem_id = None
    for sample in samples:
        if days:
            latest = days[0]
            if (
                sample.device != latest.device
                or sample.total != latest.total
                or (
                    filesystem_id is not None
                    and sample.filesystem_id is not None
                    and sample.filesystem_id != filesystem_id
                )
                or latest.measured_at - sample.measured_at > WINDOW
            ):
                break
        if sample.filesystem_id is not None:
            filesystem_id = sample.filesystem_id
        if days:
            gap = days[-1].measured_at.date() - sample.measured_at.date()
            if gap > DAY:
                break
            if not gap:
                continue
        days.append(sample)
    return days


def _target(
    level: Literal["warning", "critical", "full"],
    limit: int,
    latest: CapacitySample | None,
    rate: float | None,
    now: datetime,
) -> ForecastTargetOut:
    result = ForecastTargetOut(level=level, percent=limit, status="unavailable", estimated_at=None)
    if latest is None:
        return result
    # Ordinary thresholds match the bars. A rounded 100% need not mean zero bytes available.
    if latest.free <= 0 or (limit < 100 and percent(latest.used, latest.free) >= limit):
        result.status = "reached"
    elif rate is not None:
        # Keep the reserved blocks out of the denominator, just as capacity.percent does.
        remaining = (limit * (latest.used + latest.free) - 100 * latest.used) / 100
        try:
            crossing = latest.measured_at + timedelta(days=remaining / rate)
        except OverflowError:
            result.status = "too_far"
        else:
            if crossing <= now:
                result.status = "awaiting_reading"
            else:
                result.status = "estimated"
                result.estimated_at = crossing
    return result


def estimate(
    samples: Iterable[CapacitySample], settings: Mapping[str, int], now: datetime
) -> CapacityForecastOut:
    """Project the observed net loss of available bytes, not the growth of any directory."""
    days = daily_readings(samples)
    latest = days[0] if days else None
    result = CapacityForecastOut(
        observed_from=days[-1].measured_at if days else None,
        observed_until=latest.measured_at if latest else None,
        daily_readings=len(days),
        stale_at=None,
        growth_bytes_per_day=None,
        status="insufficient",
        targets=[],
    )
    if latest is not None:
        grace = max(
            timedelta(hours=1), timedelta(minutes=3 * settings["capacity_interval_minutes"])
        )
        result.stale_at = latest.measured_at + grace
        first = days[-1]
        span = latest.measured_at - first.measured_at
        net = first.free - latest.free
        if span:
            result.growth_bytes_per_day = net / (span / DAY)
        if latest.total <= 0 or latest.used < 0 or latest.used + latest.free <= 0:
            result.status = "invalid"
            result.growth_bytes_per_day = None
            latest = None
        elif now >= result.stale_at:
            result.status = "stale"
        elif span >= MIN_SPAN:
            if net <= 0:
                result.status = "not_growing"
            elif any(
                abs(
                    (first.free - sample.free)
                    - net * ((sample.measured_at - first.measured_at) / span)
                )
                > MAX_DEVIATION * net
                for sample in days
            ):
                result.status = "variable"
            else:
                result.status = "steady"

    rate = result.growth_bytes_per_day if result.status == "steady" else None
    result.targets = [
        _target("warning", settings["warn_percent"], latest, rate, now),
        _target("critical", settings["critical_percent"], latest, rate, now),
        _target("full", 100, latest, rate, now),
    ]
    return result
