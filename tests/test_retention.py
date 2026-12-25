"""Calendar retention, named references and safe changes to the policy."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from conftest import OPTIONS, WRITE, new_directory, record
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from disksprawl import queries, retention, scanning, settings_store
from disksprawl.app import create_app
from disksprawl.config import Settings
from disksprawl.db import PathNode, Scan, ScanEntry, transaction, utcnow


def test_closed_periods_use_local_finish_dates_and_keep_the_union(
    client: TestClient, tmp_path: Path,
) -> None:
    directory = new_directory(client, "Media")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    now = datetime(2024, 4, 2, 9, tzinfo=ZoneInfo("America/New_York"))

    def at(moment: str, name: str | None = None) -> int:
        identifier = record(client, directory, {"": 100}, tmp_path)
        with transaction(sessions) as db:
            scan = db.get(Scan, identifier)
            scan.finished_at = datetime.fromisoformat(moment)
            scan.pin_name = name
        return identifier

    old = at("2024-01-09T08:00Z", "Before")
    leap_day = at("2024-03-01T04:59Z")
    at("2024-03-11T03:59Z")  # Sunday after the DST change, just outside the three weeks.
    boundary = at("2024-03-11T04:00Z")
    # No scan the following week: the empty week still counts.
    tied = at("2024-04-01T03:59Z")
    winner = at("2024-04-01T03:59Z", "Quarter end")
    at("2024-04-01T04:00Z")  # Current month and week, outside the latest two.
    recent = at("2024-04-01T05:00Z", "After")
    latest = at("2024-04-02T06:00Z")
    failed = at("2024-04-02T07:00Z")
    with transaction(sessions) as db:
        db.get(Scan, failed).status = "failed"
        db.get(Scan, failed).has_detail = False
        db.get(Scan, winner).error_count = 1
    diff = client.get(f"/api/directories/{directory}/diff", params={"to": winner}).json()
    assert diff["from_scan"]["id"] == tied
    diff = client.get(f"/api/directories/{directory}/diff", params={"to": tied}).json()
    assert diff["from_scan"]["id"] == boundary
    policy = retention.Policy(2, 3, 2)
    assert retention.prune(sessions, directory, policy, now=now) == 3
    with sessions() as db:
        assert {s.id: s.reasons for s in retention.maps(db, directory, policy, now)} == {
            latest: ["recent"], recent: ["recent", "pinned"],
            winner: ["weekly", "monthly", "pinned"], boundary: ["weekly"],
            leap_day: ["monthly"], old: ["pinned"],
        }
        assert not db.get(Scan, tied).has_detail


def test_year_boundary_repeated_hour_and_expired_winners(client: TestClient, tmp_path: Path) -> None:
    directory = new_directory(client, "Photos")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    now = datetime(2025, 1, 2, tzinfo=ZoneInfo("America/New_York"))
    times = ["2024-11-03T05:50Z", "2024-11-03T06:10Z", "2024-12-30T04:59Z",
             "2025-01-01T04:59Z", "2025-01-01T05:00Z"]
    ids = [record(client, directory, {"": 100}, tmp_path) for _ in times]
    with transaction(sessions) as db:
        for identifier, moment in zip(ids, times, strict=True):
            db.get(Scan, identifier).finished_at = datetime.fromisoformat(moment)
        db.get(Scan, ids[0]).pin_name = "Earlier"
    with sessions() as db:
        maps = retention.maps(db, directory, retention.Policy(1, 9, 2), now)
        assert [s.reasons for s in maps] == [
            ["recent"], ["monthly"], ["weekly"], ["weekly", "monthly"], ["pinned"],
        ]
    retention.prune(sessions, directory, retention.Policy(1), now=now)
    with sessions() as db:
        maps = retention.maps(db, directory, retention.Policy(4, 9, 2), now)
        assert [(s.id, s.reasons) for s in maps] == [(ids[4], ["recent"]), (ids[0], ["pinned"])]


def test_confirmation_tracks_the_actual_maps_and_never_restores_lost_detail(
    client: TestClient, tmp_path: Path,
) -> None:
    directory = new_directory(client, "Media")
    other = new_directory(client, "Photos")
    first = record(client, directory, {"": 10}, tmp_path, 2)
    second = record(client, directory, {"": 20}, tmp_path, 1)
    latest = record(client, directory, {"": 30}, tmp_path)
    neighbor = record(client, other, {"": 40}, tmp_path, 1)
    record(client, other, {"": 50}, tmp_path)
    pin = f"/api/scans/{first}/pin"
    for name in ("", "    ", "x" * 61):
        assert client.put(pin, json={"name": name}, headers=WRITE).status_code == 422
    assert client.put(pin, json={"name": "Before"}).status_code == 403
    named = client.put(pin, json={"name": "  Before   moving  "}, headers=WRITE).json()
    assert named["pin_name"] == "Before moving"
    general = client.get("/api/settings").json()
    del general["timezone"]
    proposed = {**general, "keep_scans": 1, "warn_percent": 75}
    preview = client.post("/api/settings/preview", json=proposed, headers=WRITE).json()
    assert preview["count"] == 2
    assert client.put("/api/settings", json=proposed, headers=WRITE).status_code == 409
    # Same number of losses but a different map: the old confirmation no longer applies.
    assert client.delete(pin, headers=WRITE).status_code == 204
    pin = f"/api/scans/{second}/pin"
    assert client.put(pin, json={"name": "Instead"}, headers=WRITE).status_code == 200
    assert client.put("/api/settings", json=proposed, headers=WRITE,
                      params={"confirmation": preview["confirmation"]}).status_code == 409
    assert client.get("/api/settings").json()["warn_percent"] == 80
    assert client.get(f"/api/scans/{first}").json()["has_detail"]
    preview = client.post("/api/settings/preview", json=proposed, headers=WRITE).json()
    assert preview["count"] == 2
    assert client.put("/api/settings", json=proposed, headers=WRITE,
                      params={"confirmation": preview["confirmation"]}).status_code == 200
    assert not client.get(f"/api/scans/{neighbor}").json()["has_detail"]
    assert client.put(f"/api/scans/{first}/pin", headers=WRITE, json={"name": "Lost"}).json() == {
        "code": "scan_without_detail"
    }
    assert client.delete(pin, headers=WRITE).status_code == 409
    preview = client.get(f"/api/scans/{second}/unpin-preview").json()
    assert preview["count"] == 1
    assert client.put(pin, headers=WRITE, json={"name": "Renamed"}).status_code == 200
    assert client.delete(pin, headers=WRITE, params={"confirmation": preview["confirmation"]}).status_code == 409
    assert client.get("/api/pins").json()["items"][0]["pin_name"] == "Renamed"
    preview = client.get(f"/api/scans/{second}/unpin-preview").json()
    assert client.delete(pin, headers=WRITE, params={"confirmation": preview["confirmation"]}).status_code == 204
    assert client.put("/api/settings", headers=WRITE, json=general).status_code == 200
    history = client.get(f"/api/directories/{directory}/scans").json()["items"]
    assert [(s["id"], s["total_bytes"], s["has_detail"], s["pin_name"]) for s in history] == [
        (latest, 30, True, None), (second, 20, False, None), (first, 10, False, None),
    ]


def test_a_recreated_directory_cannot_inherit_a_loss_confirmation(
    client: TestClient, tmp_path: Path,
) -> None:
    directory = new_directory(client, "Media")
    record(client, directory, {"": 100}, tmp_path, 5)
    record(client, directory, {"": 200}, tmp_path, 4)
    values = client.get("/api/settings").json()
    del values["timezone"]
    values["keep_scans"] = 1
    preview = client.post("/api/settings/preview", json=values, headers=WRITE).json()
    assert client.delete(f"/api/directories/{directory}", headers=WRITE).status_code == 204
    replacement = new_directory(client, "Photos")
    first = record(client, replacement, {"": 300}, tmp_path, 2)
    record(client, replacement, {"": 400}, tmp_path, 1)
    rejected = client.put("/api/settings", headers=WRITE, json=values,
                          params={"confirmation": preview["confirmation"]})
    assert rejected.status_code == 409
    assert client.get(f"/api/scans/{first}").json()["has_detail"]


def test_pins_outlive_the_history_window_but_not_the_directory(settings: Settings, tmp_path: Path) -> None:
    with TestClient(create_app(settings)) as client:
        directory = new_directory(client, "Media")
        other = new_directory(client, "Photos")
        old = record(client, directory, {"": 100, "Movies": 70}, tmp_path, 4000)
        neighbor = record(client, other, {"": 300}, tmp_path)
        with transaction(client.app.state.sessions) as db:  # type: ignore[attr-defined]
            for number in range(501):
                moment = utcnow() - timedelta(hours=number + 1)
                failed = Scan(directory_id=directory, status="failed", trigger="scheduled",
                              engine="native", options=OPTIONS, queued_at=moment, finished_at=moment)
                db.add(failed)
            db.flush()
            failed_id = failed.id
        latest = record(client, directory, {"": 200, "Movies": 140}, tmp_path)
        for scan_id in (old, neighbor):
            assert client.put(f"/api/scans/{scan_id}/pin", headers=WRITE,
                              json={"name": "Reference"}).status_code == 200
        assert client.put(f"/api/scans/{failed_id}/pin", headers=WRITE,
                          json={"name": "Error"}).json() == {"code": "scan_not_completed"}
        general = client.get("/api/settings").json()
        general.pop("timezone")
        general["keep_scans"] = 1
        assert client.post("/api/settings/preview", headers=WRITE, json=general).json() == {
            "count": 0, "confirmation": None,
        }
        assert client.put("/api/settings", headers=WRITE, json=general).status_code == 200

    with TestClient(create_app(settings)) as client:
        base = f"/api/directories/{directory}"
        assert old not in {s["id"] for s in client.get(f"{base}/scans").json()["items"]}
        retained = client.get(f"{base}/retained-scans").json()["items"]
        assert [(s["id"], s["reasons"]) for s in retained] == [
            (latest, ["recent"]), (old, ["pinned"]),
        ]
        assert retained[1]["pin_name"] == "Reference"
        assert client.get(f"{base}/tree?scan={old}").json()["size"] == 100
        assert client.get(f"{base}/diff?from={old}").json()["after"] == 200
        assert client.delete(base, headers=WRITE).status_code == 204
        assert [s["id"] for s in client.get("/api/pins").json()["items"]] == [neighbor]
        assert client.get(f"/api/scans/{old}").status_code == 404


@pytest.mark.parametrize("view", ["tree", "diff"])
def test_prune_between_detail_check_and_folder_queries_does_not_split_a_map(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, view: str,
) -> None:
    directory = new_directory(client, "Media")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    old = record(client, directory, {"": 40, "Gone": 40}, tmp_path, 1)
    latest = record(client, directory, {"": 10, "New": 10}, tmp_path)
    original = queries.folder_of

    def during_read(db: Session, directory_id: int, path: str, folder: int | None) -> tuple[int, str]:
        retention.prune(sessions, directory_id, retention.Policy(1), batch=1)
        return original(db, directory_id, path, folder)

    monkeypatch.setattr(queries, "folder_of", during_read)
    url = f"/api/directories/{directory}/{view}"
    params = {"scan": old} if view == "tree" else {"from": old, "to": latest}
    result = client.get(url, params=params).json()
    assert result["children"][0]["name"] == "Gone"
    assert result["children"][0]["size" if view == "tree" else "before"] == 40
    assert client.get(url, params=params).json()["code"] == "scan_without_detail"


def test_idle_expiry_and_restart_finish_hidden_batches(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    with TestClient(create_app(settings)) as client:
        state = client.app.state  # type: ignore[attr-defined]
        directory = new_directory(client, "Media")
        old = record(client, directory, {"": 100, "Old": 70}, tmp_path)
        latest = record(client, directory, {"": 200, "New": 90}, tmp_path)
        with transaction(state.sessions) as db:
            settings_store.save(db, {"keep_scans": 1, "keep_weeks": 1})
            db.get(Scan, old).finished_at = datetime(2024, 3, 31, 12, tzinfo=UTC)
            db.get(Scan, latest).finished_at = datetime(2024, 4, 1, 12, tzinfo=UTC)
        monkeypatch.setattr(scanning, "utcnow", lambda: datetime(2024, 4, 7, tzinfo=UTC))
        state.scheduler.sweep_maps()
        assert client.get(f"/api/scans/{old}").json()["has_detail"]

        def interrupt(sessions, scan_id, batch):  # noqa: ANN001, ANN202
            with transaction(sessions) as db:
                path = db.scalar(select(ScanEntry.path_id).where(ScanEntry.scan_id == scan_id))
                db.execute(delete(ScanEntry).where(
                    ScanEntry.scan_id == scan_id, ScanEntry.path_id == path,
                ))
            raise OSError("interrupted")

        monkeypatch.setattr(scanning, "utcnow", lambda: datetime(2024, 4, 8, tzinfo=UTC))
        with monkeypatch.context() as patch:
            patch.setattr(retention, "delete_entries", interrupt)
            with pytest.raises(OSError, match="interrupted"):
                state.scanner.prune(directory)
        assert client.get(f"/api/directories/{directory}/tree?scan={old}").json()["code"] == (
            "scan_without_detail"
        )

    with TestClient(create_app(settings)) as client:
        state = client.app.state  # type: ignore[attr-defined]
        state.scheduler.sweep_maps()
        with state.sessions() as db:
            assert db.scalar(select(ScanEntry.path_id).where(ScanEntry.scan_id == old)) is None
            assert db.scalar(select(PathNode.id).where(PathNode.name == "Old")) is None
        assert client.get(f"/api/scans/{old}").json()["total_bytes"] == 100
        assert client.get(f"/api/directories/{directory}/tree").json()["size"] == 200
