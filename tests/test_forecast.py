"""Synthetic volume measurements: no scans or real files are needed to estimate capacity."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from conftest import WRITE, new_directory
from fastapi.testclient import TestClient

from disksprawl import capacity, forecast, queries
from disksprawl.db import CapacitySample, transaction
from disksprawl.settings_store import DEFAULTS

NOW = datetime(2026, 2, 1, 12, tzinfo=UTC)
DAY = timedelta(days=1)
GIB = 1024**3


def reading(age: float, used: float, usable: int = 100) -> CapacitySample:
    return CapacitySample(
        directory_id=1,
        measured_at=NOW - age * DAY,
        device="volume-a",
        total=(usable + 10) * GIB,
        used=round(used * GIB),
        free=round((usable - used) * GIB),
    )


def test_measurement_keeps_available_bytes_and_optional_filesystem_id(
    client: TestClient,
    scan_root: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    directory = new_directory(client, "Media")
    stats = SimpleNamespace(f_blocks=120, f_bfree=40, f_bavail=20, f_frsize=4096)
    monkeypatch.setattr(capacity.os, "statvfs", lambda path: stats)
    assert capacity.measure(scan_root).filesystem_id is None
    stats.f_fsid = 2**64 - 1
    measured = capacity.measure(scan_root)
    with transaction(client.app.state.sessions) as db:  # type: ignore[attr-defined]
        saved = capacity.store(db, directory, measured)
        assert saved.filesystem_id == str(stats.f_fsid)
        assert saved.free == 20 * 4096


def test_available_space_not_nominal_size_and_separate_limits() -> None:
    usable = 9 * 1024
    samples = [reading(age, usable * 0.84 - age * 8.4, usable) for age in range(40)]
    result = forecast.estimate(samples, DEFAULTS, NOW)
    assert result.status == "steady"
    assert (result.observed_from, result.observed_until) == (NOW - 30 * DAY, NOW)
    assert result.growth_bytes_per_day == pytest.approx(8.4 * GIB)
    warning, critical, full = result.targets
    assert warning.status == "reached" and warning.estimated_at is None
    assert critical.percent == 90 and critical.estimated_at is not None
    assert (critical.estimated_at - NOW) / DAY == pytest.approx(65.83, abs=0.01)
    assert full.estimated_at is not None
    assert (full.estimated_at - NOW) / DAY == pytest.approx(175.54, abs=0.01)


@pytest.mark.parametrize(
    ("uses", "reason"),
    [
        ([], "insufficient"),
        ([84] * 7, "insufficient"),
        ([84] * 8, "not_growing"),
        (list(range(84, 92)), "not_growing"),
        ([84, 90, 89, 88, 87, 86, 85, 80], "variable"),  # A cleanup, despite net growth.
    ],
)
def test_no_misleading_dates(uses: list[int], reason: str) -> None:
    result = forecast.estimate([reading(day, used) for day, used in enumerate(uses)], DEFAULTS, NOW)
    assert result.status == reason
    assert all(target.estimated_at is None for target in result.targets)
    if uses:
        assert result.targets[0].status == "reached"
    if reason == "not_growing":
        assert result.growth_bytes_per_day is not None and result.growth_bytes_per_day <= 0


def test_daily_coverage_deviation_and_freshness_boundaries() -> None:
    samples = [reading(age, 84 - 4 * age) for age in range(8)]
    samples[2] = reading(2, 83)  # Exactly a quarter of the 28 GiB change above the line.
    assert forecast.estimate(samples, DEFAULTS, NOW).status == "steady"
    assert forecast.estimate(samples, DEFAULTS, NOW + timedelta(hours=1)).status == "stale"
    daily = {**DEFAULTS, "capacity_interval_minutes": 1440}
    assert forecast.estimate(samples, daily, NOW + 2 * DAY).status == "steady"
    assert forecast.estimate(samples, daily, NOW + 3 * DAY).status == "stale"
    samples[2] = reading(2, 83.01)
    assert forecast.estimate(samples, DEFAULTS, NOW).status == "variable"
    del samples[2]
    assert forecast.estimate(samples, DEFAULTS, NOW).status == "insufficient"


def test_only_readings_can_confirm_full_or_an_overdue_estimate() -> None:
    samples = [reading(age, 99.99 - age) for age in range(8)]
    settings = {**DEFAULTS, "critical_percent": 100}
    result = forecast.estimate(samples, settings, NOW + timedelta(minutes=30))
    assert [target.status for target in result.targets] == [
        "reached",
        "awaiting_reading",
        "awaiting_reading",
    ]
    samples[0] = reading(0, 100)
    assert all(t.status == "reached" for t in forecast.estimate(samples, settings, NOW).targets)
    assert all(
        t.status == "unavailable"
        for t in forecast.estimate([reading(0, 0, 0)], settings, NOW).targets
    )


@pytest.mark.parametrize("change", ["device", "filesystem_id", "total"])
def test_a_replacement_or_resize_back_still_breaks_the_trend(
    client: TestClient, change: str
) -> None:
    directory = new_directory(client, "Media")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    with transaction(sessions) as db:
        for age in (8, 7, 6, 5, 4, 3, 2, 1, 0.25, 0):
            sample = reading(age, 84 - age)
            sample.directory_id = directory
            sample.filesystem_id = "original"
            if age == 0.25:
                setattr(sample, change, 120 * GIB if change == "total" else "replacement")
            db.add(sample)
    with sessions() as db:
        volume = queries.volumes(queries.latest_capacity(db))["volume-a"]
        result = forecast.estimate(queries.forecast_samples(db, volume), DEFAULTS, NOW)
    assert result.status == "insufficient"
    assert result.observed_from == result.observed_until == NOW


def test_history_uses_shared_readings_without_a_scan_and_tracks_settings(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    media = new_directory(client, "Media")
    photos = new_directory(client, "Photos")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    monkeypatch.setattr(queries, "utcnow", lambda: NOW)
    monkeypatch.setattr(capacity, "measure_folder", lambda *args: pytest.fail("measured on read"))

    def history(directory: int, days: int) -> dict:
        response = client.get(f"/api/directories/{directory}/capacity", params={"days": days})
        assert response.status_code == 200
        return response.json()

    assert history(media, 30)["forecast"]["status"] == "insufficient"
    with transaction(sessions) as db:
        for age in range(10):
            sample = reading(age, 84 - age)
            sample.directory_id = media if age % 2 else photos
            sample.filesystem_id = "current" if age < 3 else None
            db.add(sample)
            earlier = reading(age + 0.25, 84 - age - 0.25)
            earlier.directory_id = media
            db.add(earlier)

    short = history(media, 1)
    projection = short["forecast"]
    assert len(short["points"]) < 3
    assert projection == history(photos, 365)["forecast"]
    assert client.get("/api/dashboard").json() == {
        "forecasts": {str(media): projection}, "previous": {},
    }
    assert (projection["status"], projection["daily_readings"]) == ("steady", 10)
    assert projection["growth_bytes_per_day"] == GIB
    assert projection["targets"][0]["status"] == "reached"
    assert datetime.fromisoformat(projection["targets"][1]["estimated_at"]) == NOW + 6 * DAY

    settings = {**DEFAULTS, "warn_percent": 85, "critical_percent": 94}
    assert client.put("/api/settings", headers=WRITE, json=settings).status_code == 200
    changed = history(media, 30)["forecast"]
    assert datetime.fromisoformat(changed["targets"][0]["estimated_at"]) == NOW + DAY
    assert client.get("/api/dashboard").json()["forecasts"][str(media)] == changed
    with transaction(sessions) as db:
        newer = reading(0, 85)
        newer.directory_id = photos
        db.add(newer)
    assert history(media, 30)["forecast"]["targets"][0]["status"] == "reached"
    assert client.get("/api/queue").json()["items"] == []


def test_chart_thinning_keeps_the_endpoints_and_does_not_thin_the_forecast(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(queries, "utcnow", lambda: NOW)
    directory = new_directory(client, "Media")
    with transaction(client.app.state.sessions) as db:  # type: ignore[attr-defined]
        for quarter in range(802, -1, -1):
            age = quarter / 96
            sample = reading(age, 80 - age)
            sample.directory_id = directory
            db.add(sample)
    history = client.get(f"/api/directories/{directory}/capacity").json()
    points = history["points"]
    assert len(points) <= queries.MAX_CAPACITY_POINTS + 1
    assert datetime.fromisoformat(points[0]["measured_at"]) == NOW - 802 * timedelta(minutes=15)
    assert datetime.fromisoformat(points[-1]["measured_at"]) == NOW
    assert history["forecast"]["status"] == "steady"
    assert history["forecast"]["growth_bytes_per_day"] == pytest.approx(GIB)
