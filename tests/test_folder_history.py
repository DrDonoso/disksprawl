"""Subfolders have their own history, without keeping old trees or starting more scans."""

from datetime import timedelta
from pathlib import Path
from typing import Any

from conftest import OPTIONS, WRITE, add_directory, new_directory, record, scan, write_tree
from fastapi.testclient import TestClient
from sqlalchemy import select

from disksprawl import retention
from disksprawl.app import create_app
from disksprawl.config import Settings
from disksprawl.db import Directory, FolderMeasurement, PathNode, Scan, transaction, utcnow

FAVORITES = "/api/favorites"
GIB = 1024**3


def history(client: TestClient, directory: int, path: str, days: int = 90) -> dict[str, Any]:
    response = client.get(f"/api/directories/{directory}/folder-history",
                          params={"path": path, "days": days})
    assert response.status_code == 200, response.text
    return response.json()


def follow(client: TestClient, directory: int, path: str) -> int:
    response = client.post(FAVORITES, headers=WRITE, json={"directory_id": directory, "path": path})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def media_directory(client: TestClient) -> int:
    media = new_directory(client, "Media")
    with transaction(client.app.state.sessions) as db:  # type: ignore[attr-defined]
        directory = db.get(Directory, media)
        assert directory
        directory.created_at = directory.updated_at = utcnow() - timedelta(days=400)
    return media


def test_favorite_survives_pruning_a_lost_path_and_restart(settings: Settings, tmp_path: Path) -> None:
    with TestClient(create_app(settings)) as client:
        media = media_directory(client)
        first = record(client, media, {"": 1400 * GIB, "Movies": 860 * GIB}, tmp_path, 89)
        favorite = follow(client, media, "Movies")
        record(client, media, {"": 1300 * GIB, "Movies": 900 * GIB}, tmp_path, 45)
        record(client, media, {"": 1100 * GIB}, tmp_path, 20)
        general = client.get("/api/settings").json()
        general.pop("timezone")
        general["keep_scans"] = 1
        preview = client.post("/api/settings/preview", json=general, headers=WRITE).json()
        assert preview["count"] == 2
        assert client.put("/api/settings", json=general, headers=WRITE,
                          params={"confirmation": preview["confirmation"]}).status_code == 200
        with client.app.state.sessions() as db:  # type: ignore[attr-defined]
            assert db.scalar(select(PathNode.id).where(PathNode.name == "Movies")) is None
        assert follow(client, media, "Movies") == favorite
        short = client.get(FAVORITES, params={"days": 30}).json()["items"]
        assert len(short) == 1 and short[0]["latest"]["size"] == 900 * GIB
        assert short[0]["change"] is None
        last = record(client, media, {"": 1000 * GIB, "Movies": 976 * GIB}, tmp_path)
        retention.prune(client.app.state.sessions, media, retention.Policy(1))  # type: ignore[attr-defined]

    with TestClient(create_app(settings)) as client:
        result = history(client, media, "Movies")
        points = result["points"]
        assert result["favorite_id"] == favorite
        assert [p["size"] for p in points] == [860 * GIB, 900 * GIB, None, 976 * GIB]
        assert [p["openable"] for p in points] == [False, False, False, True]
        assert points[0]["scan_id"] == first and points[-1]["scan_id"] == last
        assert result["change"] == {
            "delta": 116 * GIB, "from_finished_at": points[0]["finished_at"],
            "to_finished_at": points[-1]["finished_at"],
        }
        item, = client.get(FAVORITES).json()["items"]
        assert item["change"] == result["change"] and item["latest"] == points[-1]
        assert item["sparkline"] == [860 * GIB, 900 * GIB, None, 976 * GIB]
        assert client.get(f"/api/scans/{first}").json()["has_detail"] is False
        assert history(client, media, "Movies", 30)["change"] is None
        assert client.delete(f"{FAVORITES}/{favorite}", headers=WRITE).status_code == 204
        assert client.get(FAVORITES).json()["items"] == []
        remaining = history(client, media, "Movies")
        assert [p["size"] for p in remaining["points"]] == [None, None, None, 976 * GIB]
        assert remaining["change"] is None and remaining["favorite_id"] is None
        assert client.get(f"/api/scans/{first}").json()["total_bytes"] == 1400 * GIB
        follow(client, media, "Movies")
        assert history(client, media, "Movies")["points"] == remaining["points"]
        assert client.delete(f"/api/directories/{media}", headers=WRITE).status_code == 204
        assert client.get(FAVORITES).json()["items"] == []
        with client.app.state.sessions() as db:  # type: ignore[attr-defined]
            assert db.scalar(select(FolderMeasurement.scan_id)) is None


def test_leaf_identity_and_validation(client: TestClient, tmp_path: Path) -> None:
    media = media_directory(client)
    other = new_directory(client, "Other")
    record(client, media, {"": 200, "One": 90, "One/Films": 80, "Two": 70, "Two/Films": 50}, tmp_path)
    record(client, other, {"": 40, "One": 30, "One/Films": 20}, tmp_path)
    for path in ("", "../Films", "/One/Films", "One//Films", "One/.", "One/\0"):
        assert client.get(f"/api/directories/{media}/folder-history", params={"path": path}).status_code == 422
        assert client.post(FAVORITES, headers=WRITE, json={"directory_id": media, "path": path}).status_code == 422
    assert client.post(FAVORITES, headers=WRITE, json={"directory_id": other, "path": "Two/Films"}).status_code == 422
    assert client.post(FAVORITES, json={"directory_id": media, "path": "One/Films"}).status_code == 403
    assert history(client, media, "One/Films")["points"][0]["size"] == 80
    assert client.get(FAVORITES).json()["items"] == []
    for directory, path in ((media, "One/Films"), (media, "Two/Films"), (other, "One/Films")):
        follow(client, directory, path)
    items = client.get(FAVORITES).json()["items"]
    assert [item["latest"]["size"] for item in items] == [80, 50, 20]
    assert all(item["change"] is None for item in items)
    assert client.get("/api/queue").json()["items"] == []


def test_incompatible_scans_end_a_trend_but_missing_readings_do_not(
    client: TestClient, tmp_path: Path,
) -> None:
    media = media_directory(client)
    record(client, media, {"": 500, "Films": 300}, tmp_path, 150)
    record(client, media, {"": 400, "Films": 200}, tmp_path, 60)
    changed = record(client, media, {"": 300, "Films": 100}, tmp_path, 50)
    baseline = record(client, media, {"": 200, "Films": 40}, tmp_path, 40)
    gap = record(client, media, {"": 180}, tmp_path, 25)
    partial = record(client, media, {"": 150, "Films": 1}, tmp_path, 20)
    last = record(client, media, {"": 100, "Films": 70}, tmp_path, 10)
    follow(client, media, "Films")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    with transaction(sessions) as db:
        old, first, missing, error, recent = (
            db.get(Scan, key) for key in (changed, baseline, gap, partial, last)
        )
        assert old and first and missing and error and recent
        old.options = {**OPTIONS, "measure": "disk"}
        first.options = {**OPTIONS, "excludes": ["a", "b"]}
        missing.options = error.options = recent.options = {**OPTIONS, "excludes": ["b", "a"]}
        error.error_count = 1
    result = history(client, media, "Films")
    assert [p["status"] for p in result["points"]] == [
        "incompatible", "incompatible", "ok", "missing_folder", "incomplete", "ok",
    ]
    assert result["points"][3]["size"] is None and result["change"]["delta"] == 30
    assert len(history(client, media, "Films", 365)["points"]) == 7
    assert history(client, media, "Films", 30)["change"] is None
    with transaction(sessions) as db:
        directory = db.get(Directory, media)
        assert directory
        directory.updated_at = utcnow() - timedelta(days=30)
    assert history(client, media, "Films")["change"] is None
    assert client.get(FAVORITES).json()["items"][0]["change"] is None


def test_follow_respects_the_storage_threshold_during_parent_scans(
    client: TestClient, scan_root: Path,
) -> None:
    write_tree(scan_root, {"Films": {"sample": 2 * 1024**2}})
    media = add_directory(client, scan_root)
    scan(client, media)
    follow(client, media, "Films")
    write_tree(scan_root, {"Films": {"sample": 100}})
    scan(client, media)
    points = history(client, media, "Films")["points"]
    assert points[0]["size"] == 2 * 1024**2
    assert points[1]["status"] == "missing_folder" and points[1]["size"] is None
    assert client.get(FAVORITES).json()["items"][0]["latest"] == points[0]


def test_history_does_not_stop_at_the_recent_scan_limit(client: TestClient, tmp_path: Path) -> None:
    media = media_directory(client)
    record(client, media, {"": 100, "Films": 50}, tmp_path, 80)
    with transaction(client.app.state.sessions) as db:  # type: ignore[attr-defined]
        for i in range(500):
            moment = utcnow() - timedelta(hours=i + 1)
            db.add(Scan(directory_id=media, status="failed", trigger="manual", engine="native",
                        options=OPTIONS, queued_at=moment, started_at=moment, finished_at=moment))
    record(client, media, {"": 90, "Films": 75}, tmp_path)
    result = history(client, media, "Films")
    assert result["change"]["delta"] == 25
    assert result["points"][1]["status"] == "incomplete"
