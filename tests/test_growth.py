"""Growth rules use only the stored scans and never replace missing evidence with zero."""

from datetime import timedelta
from pathlib import Path
from typing import Any

from conftest import OPTIONS, WRITE, new_directory, record
from fastapi.testclient import TestClient

from disksprawl import retention
from disksprawl.db import Directory, Scan, transaction, utcnow

RULES = "/api/growth-rules"
GIB = 1024**3


def rule(directory: int, **changes: Any) -> dict[str, Any]:
    return {
        "directory_id": directory, "path": "", "condition": "growth",
        "amount": 25, "unit": "GiB", "period": "previous", "enabled": True, **changes,
    }


def preview(client: TestClient, body: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"{RULES}/preview", headers=WRITE, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_rules_validate_units_periods_and_stored_targets(client: TestClient, tmp_path: Path) -> None:
    media = new_directory(client, "Media")
    other = new_directory(client, "Other")
    record(client, other, {"": 100, "Movies": 90}, tmp_path)
    base = rule(media)
    for invalid in (
        {"amount": 0}, {"amount": -1}, {"amount": 1.5}, {"amount": True}, {"amount": "1"},
        {"amount": 8192, "unit": "PiB"}, {"unit": "GB"}, {"period": "month"}, {"period": None},
        {"condition": "size"}, {"condition": "size", "period": None, "unit": "%"},
        {"path": "Movies"}, {"path": "/data/media"}, {"path": "../other"}, {"path": "a//b"},
    ):
        response = client.post(RULES, headers=WRITE, json={**base, **invalid})
        assert response.status_code == 422, invalid
    assert client.get(RULES).json() == {"items": []}
    created = client.post(RULES, headers=WRITE, json=base)
    assert created.status_code == 201 and created.json()["evaluation"]["status"] == "no_scan"
    url = f"{RULES}/{created.json()['id']}"
    nested = rule(other, path="Movies", unit="%", period="week", enabled=False)
    changed = client.put(url, headers=WRITE, json=nested)
    assert changed.json()["rule"] == nested
    assert client.get(RULES).json()["items"] == [changed.json()]
    assert client.delete(url, headers=WRITE).status_code == 204
    assert client.put(url, headers=WRITE, json=base).status_code == 404
    assert client.get(RULES).json()["items"] == []


def test_growth_is_strict_and_needs_both_measurements(client: TestClient, tmp_path: Path) -> None:
    media = new_directory(client, "Media")
    target = rule(media, path="Movies")
    record(client, media, {"": 1200 * GIB, "Movies": 945 * GIB}, tmp_path)
    assert preview(client, target)["status"] == "no_baseline"
    record(client, media, {"": 1100 * GIB, "Movies": 970 * GIB}, tmp_path)
    assert preview(client, target)["status"] == "within"
    record(client, media, {"": 1000 * GIB, "Movies": 995 * GIB + 1}, tmp_path)
    assert preview(client, target)["status"] == "exceeded"
    record(client, media, {"": 1000}, tmp_path)
    assert preview(client, target)["status"] == "missing_folder"
    record(client, media, {"": 1100, "Movies": 1000}, tmp_path)
    assert preview(client, target)["status"] == "missing_folder"
    percent = rule(media, unit="%")
    record(client, media, {"": 0}, tmp_path)
    record(client, media, {"": 400}, tmp_path)
    assert preview(client, percent)["status"] == "zero_baseline"
    record(client, media, {"": 500}, tmp_path)
    assert preview(client, percent)["status"] == "within"
    record(client, media, {"": 626}, tmp_path)
    assert preview(client, percent)["status"] == "exceeded"
    assert client.get(RULES).json()["items"] == []


def test_a_rule_survives_pruning_its_folder_but_not_deleting_its_directory(
    client: TestClient, tmp_path: Path,
) -> None:
    media = new_directory(client, "Media")
    record(client, media, {"": 100, "Movies": 50}, tmp_path)
    body = rule(media, path="Movies", unit="B")
    saved = client.post(RULES, headers=WRITE, json=body).json()
    record(client, media, {"": 70}, tmp_path)
    record(client, media, {"": 80}, tmp_path)
    retention.prune(client.app.state.sessions, media, retention.Policy(2))  # type: ignore[attr-defined]
    assert client.get(RULES).json()["items"][0]["evaluation"]["status"] == "missing_folder"
    changed = client.put(f"{RULES}/{saved['id']}", headers=WRITE, json={**body, "amount": 20})
    assert changed.status_code == 200
    record(client, media, {"": 500, "Movies": 100}, tmp_path)
    assert preview(client, body)["status"] == "missing_folder"
    record(client, media, {"": 500, "Movies": 122}, tmp_path)
    assert client.get(RULES).json()["items"][0]["evaluation"]["status"] == "exceeded"
    assert client.delete(f"/api/directories/{media}", headers=WRITE).status_code == 204
    assert client.get(RULES).json()["items"] == []


def test_week_uses_the_actual_closest_scan_even_if_unusable(
    client: TestClient, tmp_path: Path,
) -> None:
    media = new_directory(client, "Media")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    with transaction(sessions) as db:
        directory = db.get(Directory, media)
        assert directory
        directory.created_at = directory.updated_at = utcnow() - timedelta(days=14)
    record(client, media, {"": 100}, tmp_path, days_ago=7.75)
    closest = record(client, media, {"": 200}, tmp_path, days_ago=6.8)
    record(client, media, {"": 300}, tmp_path, days_ago=1)
    latest = record(client, media, {"": 310}, tmp_path)
    weekly = rule(media, period="week", unit="%")
    result = preview(client, weekly)
    assert result["status"] == "exceeded"
    assert (result["from_scan_id"], result["scan_id"]) == (closest, latest)
    assert result["from_finished_at"] == client.get(f"/api/scans/{closest}").json()["finished_at"]
    assert result["finished_at"] == client.get(f"/api/scans/{latest}").json()["finished_at"]
    assert preview(client, {**weekly, "period": "previous"})["status"] == "within"
    with transaction(sessions) as db:
        before = db.get(Scan, closest)
        assert before
        before.error_count = 1
    assert preview(client, weekly)["status"] == "incomplete"
    with transaction(sessions) as db:
        before = db.get(Scan, closest)
        assert before
        before.error_count = 0
        before.options = {**OPTIONS, "excludes": ["Downloads"]}
    assert preview(client, weekly)["status"] == "incompatible"
    retention.prune(sessions, media, retention.Policy(2))
    assert preview(client, weekly)["status"] == "missing_detail"


def test_unavailable_or_incompatible_results_are_not_comparable(
    client: TestClient, tmp_path: Path,
) -> None:
    media = new_directory(client, "Media")
    first = record(client, media, {"": 2}, tmp_path)
    last = record(client, media, {"": 80}, tmp_path)
    body = rule(media, unit="B")
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    assert preview(client, {**body, "period": "week"})["status"] == "no_baseline"
    for change in ({"measure": "disk"}, {"one_filesystem": False}):
        with transaction(sessions) as db:
            after = db.get(Scan, last)
            assert after
            after.options = {**OPTIONS, **change}
        assert preview(client, body)["status"] == "incompatible"
    with transaction(sessions) as db:
        before, after = db.get(Scan, first), db.get(Scan, last)
        assert before and after
        before.options = {**OPTIONS, "excludes": ["a", "b"]}
        after.options = {**OPTIONS, "excludes": ["b", "a"], "threads": 8}
    assert preview(client, body)["status"] == "exceeded"
    with transaction(sessions) as db:
        after = db.get(Scan, last)
        assert after
        after.error_count = 1
    assert preview(client, body)["status"] == "incomplete"
    with transaction(sessions) as db:
        directory, after = db.get(Directory, media), db.get(Scan, last)
        assert directory and after
        after.error_count = 0
        directory.updated_at = utcnow()
    assert preview(client, body)["status"] == "incompatible"
