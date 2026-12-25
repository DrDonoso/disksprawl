"""Notifications: devices register and choose what they are told; the end of scans and the volumes
that fill up are queued for them and sent, tried again while push services fail, and forgotten
when push services say so."""

import sqlite3
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from alembic import command
from alembic.config import Config
from conftest import OPTIONS, WRITE, add_directory, new_directory, record, scan, write_tree
from fastapi.testclient import TestClient
from push_helpers import Browser, PushService
from pydantic import SecretStr
from sqlalchemy import func, select

from disksprawl import retention, webpush
from disksprawl.app import create_app
from disksprawl.config import Settings
from disksprawl.db import (
    CapacitySample,
    PushMessage,
    PushSubscription,
    Scan,
    transaction,
    utcnow,
)
from disksprawl.notifications import (
    MAX_DEVICES,
    Notifier,
    format_bytes,
    format_duration,
    listed,
    texts_of,
)

GIB = 1024**3
MIB = 1024**2
PASSWORD = "correct horse battery"
SCANS_ONLY = {"capacity": False}
CAPACITY_ONLY = {"manual_scans": False, "failed_scans": False}


def register(client: TestClient, browser: Browser, **choices: bool | int) -> dict[str, Any]:
    """Turns notifications on for `browser`, as the interface does, then makes its choices."""
    response = client.put("/api/push/subscription", json=browser.subscription(), headers=WRITE)
    assert response.status_code == 200, response.text
    if choices:
        body = {"endpoint": browser.endpoint, **choices}
        response = client.patch("/api/push/subscription", json=body, headers=WRITE)
        assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def tick(client: TestClient, minutes: float = 0) -> None:
    notifier = client.app.state.notifier  # type: ignore[attr-defined]
    notifier.tick(utcnow() + timedelta(minutes=minutes))


def sessions(client: TestClient) -> Any:
    return client.app.state.sessions  # type: ignore[attr-defined]


def finished(
    client: TestClient,
    directory: int,
    status: str = "completed",
    *,
    trigger: str = "manual",
    total: int = 3 * GIB,
    message: str | None = None,
) -> int:
    """A scan that has just ended."""
    now = utcnow()
    with transaction(sessions(client)) as db:
        row = Scan(
            directory_id=directory, status=status, trigger=trigger, engine="native",
            options=OPTIONS, queued_at=now, started_at=now, finished_at=now,
            duration_seconds=720.0, total_bytes=total if status == "completed" else None,
            file_count=1, dir_count=1, error_count=0, error_sample=[], message=message,
            has_detail=False,
        )
        db.add(row)
        db.flush()
        return row.id


def measure(client: TestClient, directory: int, percent: float, device: str,
            at: datetime | None = None, filesystem_id: str | None = None) -> None:
    """A capacity sample of a 100 GiB volume used at `percent`."""
    used = int(100 * GIB * percent / 100)
    with transaction(sessions(client)) as db:
        db.add(CapacitySample(directory_id=directory, measured_at=at or utcnow(), total=100 * GIB,
                              used=used, free=100 * GIB - used, device=device,
                              filesystem_id=filesystem_id))


def told(service: PushService, browser: Browser) -> list[tuple[str, str]]:
    return [(item["title"], item["body"]) for item in service.notifications(browser)]


def count(client: TestClient, model: Any) -> int:
    with sessions(client)() as db:
        return int(db.scalar(select(func.count()).select_from(model)) or 0)


def test_a_device_registers_and_chooses_what_it_is_told(client: TestClient) -> None:
    key = client.get("/api/push").json()["public_key"]
    assert webpush.browser_key(key)
    browser = Browser()
    defaults = {"manual_scans": True, "scheduled_scans": False, "failed_scans": True,
                "capacity": True, "forecast_lead_days": 0, "growth_alerts": False}
    assert register(client, browser) == defaults
    chosen = register(client, browser, scheduled_scans=True, capacity=False, forecast_lead_days=365)
    assert chosen == {**defaults, "scheduled_scans": True, "capacity": False, "forecast_lead_days": 365}
    # Each opening registers it again (in Spanish now): its choices stay.
    browser.locale = "es"
    assert register(client, browser) == chosen
    with sessions(client)() as db:
        device = db.scalars(select(PushSubscription)).one()
    assert (device.locale, device.origin, device.session_hash) == ("es", "http://testserver", None)

    assert client.post("/api/push/unsubscribe", json={"endpoint": browser.endpoint},
                       headers=WRITE).status_code == 204
    answer = client.patch("/api/push/subscription",
                          json={"endpoint": browser.endpoint, "capacity": True}, headers=WRITE)
    assert (answer.status_code, answer.json()) == (404, {"code": "push_subscription_not_found"})


def test_forecast_lead_is_a_whole_number_of_days_per_device(client: TestClient) -> None:
    browser = Browser()
    chosen = register(client, browser, forecast_lead_days=1)
    for value in (-1, 366, 1.5, True, "7"):
        response = client.patch("/api/push/subscription", headers=WRITE,
                                json={"endpoint": browser.endpoint, "forecast_lead_days": value})
        assert response.status_code == 422
    response = client.patch("/api/push/subscription", headers=WRITE,
                            json={"endpoint": browser.endpoint, "forecast_lead_days": None})
    assert response.json() == chosen
    assert register(client, browser, forecast_lead_days=0)["capacity"] is True


def test_registrations_are_checked(client: TestClient) -> None:
    browser = Browser()
    keys = browser.subscription()["keys"]
    for body, code in (
        (browser.subscription(endpoint="https://push.example.net/x"), "push_service_unsupported"),
        (browser.subscription(endpoint="http://fcm.googleapis.com/x"), "push_service_unsupported"),
        (browser.subscription(keys={**keys, "p256dh": "AAAA"}), "invalid_request"),
        (browser.subscription(keys={**keys, "auth": "c2hvcnQ"}), "invalid_request"),
        (browser.subscription(locale="fr"), "invalid_request"),
        (browser.subscription(extra=True), "invalid_request"),
    ):
        answer = client.put("/api/push/subscription", json=body, headers=WRITE)
        assert (answer.status_code, answer.json()["code"]) == (422, code), body
    assert count(client, PushSubscription) == 0


def test_the_devices_unused_for_longest_are_forgotten(client: TestClient) -> None:
    browsers = [Browser(endpoint=f"https://fcm.googleapis.com/fcm/send/d{index}")
                for index in range(MAX_DEVICES + 1)]
    for browser in browsers:
        register(client, browser)
    with sessions(client)() as db:
        endpoints = set(db.scalars(select(PushSubscription.endpoint)))
    assert endpoints == {browser.endpoint for browser in browsers[1:]}


def test_the_end_of_a_scan_is_told(client: TestClient, scan_root: Path,
                                   push_service: PushService) -> None:
    write_tree(scan_root / "media", {"a": 1000, "b": {"c": 2000}})
    directory = add_directory(client, scan_root / "media")
    browser = Browser()
    register(client, browser, **SCANS_ONLY)
    scan(client, directory)
    tick(client)
    (first,) = push_service.messages(browser)
    assert first["web_push"] == 8030
    notification = first["notification"]
    assert notification["title"] == "Scan finished: media"
    assert notification["body"].endswith(" s.") and "Took" in notification["body"]
    assert notification["navigate"] == f"http://testserver/directories/{directory}"
    assert notification["tag"] == f"scan-{directory}"
    assert notification["lang"] == "en-GB"
    assert notification["icon"] == "http://testserver/icon-192.png"
    assert notification["badge"] == "http://testserver/badge-96.png"
    assert push_service.requests[0].headers["Topic"] == f"scan-{directory}"

    # Told once; the next scan compares with this one.
    tick(client)
    scan(client, directory)
    tick(client)
    assert len(push_service.requests) == 2
    assert "no change since the previous scan" in push_service.notifications(browser)[1]["body"]


def test_the_end_of_a_scan_is_told_at_once(settings: Settings, scan_root: Path,
                                           push_service: PushService,
                                           monkeypatch: pytest.MonkeyPatch) -> None:
    """In the app, rounds run in a thread of their own, and the end of a scan starts one."""
    monkeypatch.setattr(Notifier, "paused", False)
    write_tree(scan_root / "media", {"a": 1000})
    with TestClient(create_app(settings)) as client:
        directory = add_directory(client, scan_root / "media")
        browser = Browser()
        register(client, browser, **SCANS_ONLY)
        scan(client, directory)
        deadline = time.monotonic() + 10
        while not push_service.requests and time.monotonic() < deadline:
            time.sleep(0.05)
    assert [item["title"] for item in push_service.notifications(browser)] == [
        "Scan finished: media"
    ]


def test_each_device_is_told_what_it_chose(client: TestClient,
                                           push_service: PushService) -> None:
    directory = new_directory(client, "Media")
    english = Browser()
    spanish = Browser(endpoint="https://web.push.apple.com/device-2", locale="es")
    register(client, english, **SCANS_ONLY)
    register(client, spanish, manual_scans=False, scheduled_scans=True, failed_scans=False,
             capacity=False)
    for status, trigger, total, message in (
        ("completed", "manual", 3 * GIB, None),
        ("completed", "scheduled", 3 * GIB + 512 * MIB, None),
        ("failed", "manual", 0, "path_not_found"),
        ("failed", "scheduled", 0, "engine_failed: exit status 2: /data/x"),
        ("interrupted", "scheduled", 0, "interrupted"),
        # Cancelling tells nobody.
        ("cancelled", "manual", 0, None),
    ):
        finished(client, directory, status, trigger=trigger, total=total, message=message)
        tick(client)
    assert told(push_service, english) == [
        ("Scan finished: Media", "3\u00a0GiB. Took 12 min."),
        ("Scan failed: Media", "The folder does not exist (it may not be mounted)."),
        # Never the details, which may quote folders.
        ("Scan failed: Media", "The scan engine failed."),
        ("Scan interrupted: Media", "A restart of DiskSprawl interrupted it."),
    ]
    assert told(push_service, spanish) == [
        ("Escaneo terminado: Media",
         "3,5\u00a0GiB, +512\u00a0MiB desde el escaneo anterior. Ha tardado 12 min."),
    ]
    assert count(client, PushMessage) == 0


def test_scans_of_earlier_versions_are_never_told(settings: Settings,
                                                  push_service: PushService) -> None:
    settings.data_dir.mkdir(parents=True)
    config = Config()
    config.set_main_option("script_location", "disksprawl:migrations")
    config.set_main_option("sqlalchemy.url", f"sqlite:///{settings.database_path}")
    config.attributes["configure_logger"] = False
    command.upgrade(config, "0002")
    with sqlite3.connect(settings.database_path) as connection:
        connection.execute(
            "INSERT INTO directories (id, name, path, enabled, position, engine, threads, pace,"
            " low_priority, measure, one_filesystem, excludes, created_at, updated_at)"
            " VALUES (1, 'Storage', '/data/storage', 1, 0, 'native', 1, 'gentle', 1, 'disk', 1,"
            " '[]', '2026-11-17 00:00:00', '2026-11-17 00:00:00')"
        )
        connection.execute(
            "INSERT INTO scans (directory_id, status, trigger, engine, options, queued_at,"
            " finished_at, total_bytes, error_count, error_sample, has_detail)"
            " VALUES (1, 'completed', 'manual', 'native', '{}', '2026-11-18 03:00:00',"
            " '2026-11-18 03:10:00', 1000, 0, '[]', 0)"
        )
    with TestClient(create_app(settings)) as client:
        register(client, Browser(), **SCANS_ONLY)
        tick(client)
    assert push_service.requests == []


def test_with_a_password_signing_out_pauses_them(settings: Settings,
                                                 push_service: PushService) -> None:
    protected = settings.model_copy(update={"auth_password": SecretStr(PASSWORD)})
    with TestClient(create_app(protected)) as client:
        browser = Browser()
        assert client.put("/api/push/subscription", json=browser.subscription(),
                          headers=WRITE).status_code == 401

        def sign_in() -> None:
            body = {"password": PASSWORD}
            assert client.post("/api/auth/login", json=body, headers=WRITE).status_code == 204

        sign_in()
        register(client, browser, **SCANS_ONLY)
        directory = new_directory(client, "Media")
        finished(client, directory)
        tick(client)
        assert len(push_service.requests) == 1

        client.post("/api/auth/logout", headers=WRITE)
        finished(client, directory)
        tick(client)
        assert len(push_service.requests) == 1

        # Signed in again, the interface registers the device again: its choices were kept.
        sign_in()
        assert register(client, browser)["capacity"] is False
        finished(client, directory)
        tick(client)
        assert len(push_service.requests) == 2


def test_what_push_services_answer(client: TestClient, push_service: PushService) -> None:
    directory = new_directory(client, "Media")
    gone, refusing, flaky = (Browser(endpoint=f"https://fcm.googleapis.com/fcm/send/{name}")
                             for name in ("gone", "refusing", "flaky"))
    for browser in (gone, refusing, flaky):
        register(client, browser, **SCANS_ONLY)
    push_service.answers = {gone.endpoint: 410, refusing.endpoint: 400, flaky.endpoint: None}

    finished(client, directory)
    tick(client)
    with sessions(client)() as db:
        failures = {
            endpoint: value
            for endpoint, value in db.execute(
                select(PushSubscription.endpoint, PushSubscription.failures)
            )
        }
    # Gone: forgotten at once. Refused: not sent again. Unreachable: tried again later.
    assert failures == {refusing.endpoint: 1, flaky.endpoint: 0}
    assert count(client, PushMessage) == 1
    tick(client, minutes=1)
    assert len(push_service.requests) == 3
    tick(client, minutes=3)
    assert len(push_service.requests) == 4
    push_service.answers[flaky.endpoint] = 201
    tick(client, minutes=6)
    assert len(push_service.requests) == 4
    tick(client, minutes=9)
    assert [request.url for request in push_service.requests[4:]] == [flaky.endpoint]
    assert len(told(push_service, flaky)) == 3
    assert count(client, PushMessage) == 0

    # Refused three times in a row: forgotten.
    for minutes in (10, 11):
        finished(client, directory)
        tick(client, minutes=minutes)
    with sessions(client)() as db:
        assert set(db.scalars(select(PushSubscription.endpoint))) == {flaky.endpoint}

    # What cannot be sent within a day is dropped.
    push_service.answers[flaky.endpoint] = None
    finished(client, directory)
    tick(client, minutes=12)
    tick(client, minutes=12 + 24 * 60)
    assert count(client, PushMessage) == 0


def test_a_newer_notification_replaces_one_still_waiting(client: TestClient,
                                                         push_service: PushService) -> None:
    """Notifications about the same directory replace each other on a device: one waiting to be
    tried again is dropped when a newer one comes, or it would arrive later and replace it."""
    directory = new_directory(client, "Media")
    browser = Browser()
    register(client, browser, **SCANS_ONLY)
    push_service.status = None
    finished(client, directory, "failed", message="path_not_found")
    tick(client)
    push_service.status = 201
    finished(client, directory)
    tick(client, minutes=3)
    assert told(push_service, browser)[1:] == [("Scan finished: Media", "3\u00a0GiB. Took 12 min.")]
    assert count(client, PushMessage) == 0


def test_a_choice_changed_meanwhile_is_respected(client: TestClient,
                                                 push_service: PushService) -> None:
    directory = new_directory(client, "Media")
    browser = Browser()
    register(client, browser, **SCANS_ONLY)
    push_service.status = 503
    finished(client, directory)
    tick(client)
    push_service.status = 201
    register(client, browser, manual_scans=False)
    tick(client, minutes=3)
    assert len(push_service.requests) == 1
    assert count(client, PushMessage) == 0


def test_volumes_reaching_a_threshold_are_told_once(client: TestClient,
                                                    push_service: PushService) -> None:
    media = new_directory(client, "Media")
    images = new_directory(client, "Imágenes")
    backups = new_directory(client, "Backups")
    english = Browser()
    spanish = Browser(endpoint="https://web.push.apple.com/device-2", locale="es")
    for browser in (english, spanish):
        register(client, browser, **CAPACITY_ONLY)
    # Media and Imágenes share a volume; Backups has another one.
    measure(client, media, 85, "volume-a")
    measure(client, images, 85, "volume-a")
    measure(client, backups, 50, "volume-b")
    tick(client)
    assert told(push_service, english) == [
        ("Volume nearly full", "Media and Imágenes: 85% used, 15\u00a0GiB free.")
    ]
    assert told(push_service, spanish) == [
        ("Volumen casi lleno", "Media e Imágenes: 85\u00a0% usado, 15\u00a0GiB libres.")
    ]
    navigate = push_service.notifications(english)[0]["navigate"]
    assert navigate == f"http://testserver/directories/{media}"

    def levels(*steps: float) -> list[tuple[str, str]]:
        """Measures volume a at each step, a round after each one: what English was told."""
        before = len(told(push_service, english))
        for percent in steps:
            measure(client, media, percent, "volume-a")
            tick(client)
        return told(push_service, english)[before:]

    def critical(text: str) -> list[tuple[str, str]]:
        return [("Volume almost out of space", f"Media and Imágenes: {text}")]

    assert levels(85, 86) == []
    assert levels(91) == critical("91% used, 9\u00a0GiB free.")
    # Hovering around a threshold tells nothing: it must drop two points below it first.
    assert levels(89, 90, 88.5) == []
    assert levels(87, 90) == critical("90% used, 10\u00a0GiB free.")
    assert levels(70, 81) == [
        ("Volume nearly full", "Media and Imágenes: 81% used, 19\u00a0GiB free.")
    ]

    # A device that turns them on later is told the volumes already full, and so is one that
    # turns them off and on again.
    late = Browser(endpoint="https://updates.push.services.mozilla.com/wpush/v2/late")
    register(client, late, **CAPACITY_ONLY)
    register(client, spanish, capacity=False)
    register(client, spanish, capacity=True)
    before = len(told(push_service, spanish))
    tick(client)
    assert told(push_service, late) == [
        ("Volume nearly full", "Media and Imágenes: 81% used, 19\u00a0GiB free.")
    ]
    assert told(push_service, spanish)[before:] == [
        ("Volumen casi lleno", "Media e Imágenes: 81\u00a0% usado, 19\u00a0GiB libres.")
    ]


def growing_volume(client: TestClient, percent: int, now: datetime) -> int:
    media = new_directory(client, "Media")
    with transaction(sessions(client)) as db:
        for age in range(10, -1, -1):
            used = (percent - age) * GIB
            db.add(CapacitySample(directory_id=media, measured_at=now - timedelta(days=age),
                                  device="shared", total=100 * GIB, used=used, free=100 * GIB - used))
    return media


def test_each_device_gets_one_advance_notice_per_shared_volume_window(
    client: TestClient, settings: Settings, push_service: PushService,
) -> None:
    now = datetime(2026, 3, 1, 12, tzinfo=UTC)
    media = growing_volume(client, 75, now)
    photos = new_directory(client, "Photos")
    measure(client, photos, 75, "shared", now)
    english = Browser()
    spanish = Browser(endpoint="https://web.push.apple.com/phone", locale="es")
    off = Browser(endpoint="https://web.push.apple.com/off")
    register(client, english, forecast_lead_days=5)
    register(client, spanish, forecast_lead_days=4, capacity=False)
    register(client, off)
    notifier = Notifier(sessions(client), settings)
    notifier.tick(now)
    assert told(push_service, english) == [
        ("Volume forecast: warning threshold",
         "Media and Photos: at this rate, the volume could reach 80% in about 5 days.")
    ]
    assert push_service.notifications(english)[0]["navigate"].endswith(f"/directories/{media}#history")
    assert told(push_service, spanish) == []

    # A restart, a stale reading and the next sample inside the same window do not re-arm it.
    notifier = Notifier(sessions(client), settings)
    notifier.tick(now)
    notifier.tick(now + timedelta(hours=1))
    later = now + timedelta(hours=2)
    measure(client, media, 75.1, "shared", later, filesystem_id="first-known-id")
    notifier.tick(later)
    assert len(told(push_service, english)) == 1
    assert told(push_service, spanish) == []

    # The projected crossing moves outside both windows, then back within both.
    measure(client, photos, 74.5, "shared", later + timedelta(minutes=5))
    notifier.tick(later + timedelta(minutes=5))
    tomorrow = now + timedelta(days=1)
    measure(client, media, 76, "shared", tomorrow)
    notifier.tick(tomorrow)
    notifier.tick(tomorrow)
    assert len(told(push_service, english)) == 2
    assert told(push_service, spanish) == [
        ("Previsión del volumen: umbral de aviso",
         "Media y Photos: a este ritmo, el volumen podría llegar al 80\u00a0% en aproximadamente 4 días.")
    ]
    assert told(push_service, off) == []


def test_forecast_advances_to_the_next_limit_without_replacing_actual_alerts(
    client: TestClient, settings: Settings, push_service: PushService,
) -> None:
    now = datetime(2026, 3, 1, 12, tzinfo=UTC)
    media = growing_volume(client, 79, now)
    browser = Browser()
    register(client, browser, forecast_lead_days=10)
    notifier = Notifier(sessions(client), settings)
    notifier.tick(now)
    for day in range(1, 12):
        moment = now + timedelta(days=day)
        measure(client, media, 79 + day, "shared", moment)
        notifier.tick(moment)
    notices = push_service.notifications(browser)
    projected = [n for n in notices if n["tag"].startswith("forecast-")]
    assert [n["title"] for n in projected] == [
        "Volume forecast: warning threshold", "Volume forecast: critical threshold",
        "Volume forecast: out of space",
    ]
    assert ["100%" in n["body"] for n in projected] == [False, False, True]
    assert [n["title"] for n in notices if n["tag"].startswith("volume-")] == [
        "Volume nearly full", "Volume almost out of space",
    ]


def test_preferences_and_thresholds_cancel_obsolete_forecast_retries(
    client: TestClient, settings: Settings, push_service: PushService,
) -> None:
    now = datetime(2026, 3, 1, 12, tzinfo=UTC)
    growing_volume(client, 84, now)
    browser = Browser()
    register(client, browser, forecast_lead_days=7, capacity=False)
    notifier = Notifier(sessions(client), settings)
    push_service.status = 503
    notifier.tick(now)
    assert count(client, PushMessage) == 1
    limits = client.get("/api/settings").json()
    del limits["timezone"]
    assert client.put("/api/settings", headers=WRITE, json={**limits, "critical_percent": 100}).is_success
    notifier.tick(now + timedelta(minutes=3))
    assert len(push_service.requests) == 1
    assert count(client, PushMessage) == 0

    # At 100%, critical and full coincide. Only one of them is next.
    register(client, browser, forecast_lead_days=20)
    notifier.tick(now + timedelta(minutes=4))
    assert count(client, PushMessage) == 1
    assert "100%" in told(push_service, browser)[-1][1]
    register(client, browser, forecast_lead_days=0)
    notifier.tick(now + timedelta(minutes=8))
    assert len(push_service.requests) == 2
    assert count(client, PushMessage) == 0


def test_a_local_spike_is_told_once_in_each_opted_in_language(
    client: TestClient, tmp_path: Path, push_service: PushService,
) -> None:
    media = new_directory(client, "Media")
    english = Browser()
    spanish = Browser("https://web.push.apple.com/es", "es")
    quiet = Browser("https://web.push.apple.com/quiet")
    for device in (english, spanish):
        register(client, device, manual_scans=False, growth_alerts=True)
    register(client, quiet, manual_scans=False)
    before = record(client, media, {"": 1300 * GIB, "Movies": 945 * GIB}, tmp_path)
    body = {"directory_id": media, "path": "Movies", "condition": "growth",
            "amount": 25, "unit": "GiB", "period": "previous", "enabled": True}
    assert client.post("/api/growth-rules", json=body, headers=WRITE).status_code == 201
    after = record(client, media, {"": 1300 * GIB - 173 * GIB // 2, "Movies": 976 * GIB}, tmp_path)
    tick(client)
    assert register(client, english)["growth_alerts"]
    assert client.get("/api/growth-rules").json()["items"][0]["evaluation"]["status"] == "exceeded"
    tick(client)
    assert len(push_service.requests) == 2 and not told(push_service, quiet)
    assert told(push_service, spanish)[0][0] == "Una carpeta ha crecido 31\u00a0GiB"
    (notice,) = push_service.notifications(english)
    assert notice["title"] == "A folder grew by 31\u00a0GiB"
    assert "945\u00a0GiB to 976\u00a0GiB" in notice["body"] and "25\u00a0GiB" in notice["body"]
    assert "Movies" not in str(notice) and "/data/" not in str(notice)
    url = urlsplit(notice["navigate"])
    assert url.path == f"/directories/{media}" and url.fragment == "contents"
    params = parse_qs(url.query)
    assert params["view"] == ["changes"] and params["scan"] == [str(after)]
    assert params["from"] == [str(before)]
    evidence = f"/api/directories/{media}/diff?to={after}&from={before}&folder={params['folder'][0]}"
    diff = client.get(evidence).json()
    assert (diff["path"], diff["before"], diff["after"]) == ("Movies", 945 * GIB, 976 * GIB)
    retention.prune(sessions(client), media, retention.Policy(1))
    assert client.get(evidence).json()["code"] == "scan_without_detail"


def test_a_size_breach_needs_a_known_reading_below_the_limit_to_rearm(
    client: TestClient, tmp_path: Path, push_service: PushService,
) -> None:
    media = new_directory(client, "Media")
    browser = Browser()
    register(client, browser, manual_scans=False, growth_alerts=True)

    def size(amount: int) -> int:
        return record(client, media, {"": 500, "Video": 400, "Video/Movies": amount}, tmp_path)

    size(101)
    body = {"directory_id": media, "path": "Video/Movies", "condition": "size",
            "amount": 100, "unit": "B", "period": None, "enabled": True}
    rule = client.post("/api/growth-rules", json=body, headers=WRITE).json()
    url = f"/api/growth-rules/{rule['id']}"
    size(100)
    tick(client)
    assert not told(push_service, browser)
    first = size(101)
    tick(client)
    assert client.put(url, json=body, headers=WRITE).is_success
    record(client, media, {"": 300}, tmp_path)
    incomplete = size(1)
    with transaction(sessions(client)) as db:
        scan_row = db.get(Scan, incomplete)
        assert scan_row
        scan_row.error_count = 1
    size(100)
    size(110)
    tick(client)
    (notice,) = push_service.notifications(browser)
    params = parse_qs(urlsplit(notice["navigate"]).query)
    assert set(params) == {"scan", "folder"} and params["scan"] == [str(first)]
    query = f"scan={first}&folder={params['folder'][0]}"
    tree = client.get(f"/api/directories/{media}/tree?{query}").json()
    assert (tree["path"], tree["size"]) == ("Video/Movies", 101)
    other = new_directory(client, "Other")
    other_scan = record(client, other, {"": 1000, "Movies": 900}, tmp_path)
    unrelated = f"/api/directories/{other}/tree?scan={other_scan}&folder={params['folder'][0]}"
    assert client.get(unrelated).json()["code"] == "path_not_found"
    size(99)
    size(102)
    tick(client)
    tick(client)
    assert len(told(push_service, browser)) == 2
    assert client.put(url, json={**body, "enabled": False}, headers=WRITE).is_success
    size(90)
    size(103)
    tick(client)
    assert len(told(push_service, browser)) == 2


def test_growth_retries_keep_one_event_and_stop_on_pause_or_opt_out(
    client: TestClient, tmp_path: Path, push_service: PushService,
) -> None:
    media = new_directory(client, "Media")
    browser = Browser()
    register(client, browser, manual_scans=False, growth_alerts=True)
    body = {"directory_id": media, "path": "", "condition": "growth",
            "amount": 25, "unit": "%", "period": "previous", "enabled": True}
    rule = client.post("/api/growth-rules", json=body, headers=WRITE).json()
    url = f"/api/growth-rules/{rule['id']}"
    for amount in (100, 125, 250):
        record(client, media, {"": amount}, tmp_path)
    push_service.status = 503
    tick(client)
    assert count(client, PushMessage) == 1
    tick(client, minutes=1)
    assert len(push_service.requests) == 1
    push_service.status = 201
    tick(client, minutes=3)
    tick(client, minutes=4)
    first, retry = push_service.notifications(browser)
    assert first == retry and "100%" in first["title"] and count(client, PushMessage) == 0
    push_service.status = 503
    record(client, media, {"": 500}, tmp_path)
    tick(client, minutes=5)
    assert count(client, PushMessage) == 1
    assert client.put(url, json={**body, "enabled": False}, headers=WRITE).is_success
    assert count(client, PushMessage) == 0
    assert client.put(url, json=body, headers=WRITE).is_success
    record(client, media, {"": 1000}, tmp_path)
    tick(client, minutes=8)
    assert count(client, PushMessage) == 1
    register(client, browser, growth_alerts=False)
    assert count(client, PushMessage) == 0


@pytest.mark.parametrize(
    ("locale", "size", "text"),
    [
        ("en", 512, "512\u00a0B"),
        ("en", 1023 * 1024, "1,023\u00a0KiB"),
        ("en", int(1.5 * GIB), "1.5\u00a0GiB"),
        ("en", int(12.34 * 1024**4), "12.3\u00a0TiB"),
        ("es", int(1.5 * GIB), "1,5\u00a0GiB"),
        ("es", 1023 * 1024, "1023\u00a0KiB"),
        ("es", -4 * MIB, "\u22124\u00a0MiB"),
    ],
)
def test_sizes_are_written_as_the_interface_writes_them(locale: str, size: int, text: str) -> None:
    assert format_bytes(size, texts_of(locale)) == text


def test_durations_and_lists_are_written_as_the_interface_writes_them() -> None:
    english, spanish = texts_of("en"), texts_of("es")
    assert [format_duration(value, english) for value in (12.4, 89, 3900, 200_000)] == [
        "12 s", "1 min", "1 h 05 min", "2 days"
    ]
    assert format_duration(200_000, spanish) == "2 días"
    assert listed(["Media"], english) == "Media"
    assert listed(["Media", "Photos", "Backups"], english) == "Media, Photos and Backups"
    assert listed(["Media", "Hijos"], spanish) == "Media e Hijos"
    assert listed(["Media", "Hielo"], spanish) == "Media y Hielo"
    assert listed(["A", "B", "C", "D", "E"], spanish) == "A, B, C y 2 más"
