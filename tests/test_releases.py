import asyncio
from unittest.mock import MagicMock, Mock

import pytest
from fastapi.testclient import TestClient

from disksprawl import releases
from disksprawl.app import create_app
from disksprawl.config import Settings


@pytest.fixture
def github(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    connection = MagicMock()
    monkeypatch.setattr(releases, "HTTPSConnection", connection)
    return connection


def test_only_the_status_route_checks_the_public_release(settings: Settings, github: MagicMock) -> None:
    connection = github.return_value
    response = connection.getresponse.return_value.__enter__.return_value
    response.status = 200
    response.read.return_value = b'{"tag_name":"20261115.02"}'
    with TestClient(create_app(settings.model_copy(update={"image_tag": "20261115"}))) as client:
        assert client.get("/api/version").json() == {"version": "20261115", "build_date": ""}
        github.assert_not_called()
        assert client.get("/api/version/status").json() == {
            "version": "20261115", "status": "available", "latest": "20261115.02",
        }
    github.assert_called_once_with("api.github.com", timeout=4)
    assert connection.request.call_args.args == ("GET", "/repos/DrDonoso/disksprawl/releases/latest")
    assert set(connection.request.call_args.kwargs["headers"]) == {"User-Agent", "Accept"}


@pytest.mark.parametrize(("version", "status"), [
    ("development", "local"), ("ci", "local"), ("latest", "unknown"), ("20260230", "unknown"),
])
def test_no_lookup_for_non_release_images(version: str, status: str, github: MagicMock) -> None:
    result = asyncio.run(releases.ReleaseChecker(version).status())
    assert result.status == status and result.latest is None
    github.assert_not_called()


@pytest.mark.parametrize(("version", "latest", "expected"), [
    ("20261115", "v20261115.01", "current"),
    ("20261115.9", "20261115.10", "available"),
    ("20261115.10", "20261115.2", "current"),
    ("v20261115.99", "20261116", "available"),
])
def test_orders_by_date_then_revision(
    version: str, latest: str, expected: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(releases, "_latest_tag", lambda: latest)
    assert asyncio.run(releases.ReleaseChecker(version).status()).status == expected


@pytest.mark.parametrize(("status", "body"), [
    (302, b'{"tag_name":"20261115"}'), (403, b'{"tag_name":"20261115"}'),
    (200, b"{"), (200, b'{"tag_name":null}'), (200, b'{"tag_name":"not-a-release"}'),
    pytest.param(200, b'{"tag_name":"20261115"}' + b" " * releases.MAX_RELEASE_BYTES, id="too-large"),
])
def test_bad_responses_never_claim_to_be_current(
    status: int, body: bytes, github: MagicMock, caplog: pytest.LogCaptureFixture
) -> None:
    response = github.return_value.getresponse.return_value.__enter__.return_value
    response.status = status
    response.read.return_value = body
    result = asyncio.run(releases.ReleaseChecker("20261115").status())
    assert result.status == "unknown" and result.latest is None
    assert "Could not check" in caplog.text
    github.return_value.request.assert_called_once()


def test_visitors_share_a_lookup_and_errors_expire_before_successes(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = Mock(return_value=0)
    fetch = Mock(side_effect=[TimeoutError(), "20261115", "20261115.02"])
    monkeypatch.setattr(releases, "monotonic", clock)
    monkeypatch.setattr(releases, "_latest_tag", fetch)
    checker = releases.ReleaseChecker("20261115")

    async def visit() -> None:
        first, second = await asyncio.gather(checker.status(), checker.status())
        assert first.status == second.status == "unknown"
        clock.return_value = 299
        assert (await checker.status()).status == "unknown"
        clock.return_value = 300
        assert (await checker.status()).status == "current"
        clock.return_value = 3899
        assert (await checker.status()).status == "current"
        clock.return_value = 3900
        assert (await checker.status()).status == "available"

    asyncio.run(visit())
    assert fetch.call_count == 3
