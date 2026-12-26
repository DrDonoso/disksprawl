"""On-demand file metadata is separate from the saved folder map."""

import asyncio
import os
import threading
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import pytest
from conftest import WRITE, add_directory, record, running_as_root, write_tree
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import select

from disksprawl import api, inspection
from disksprawl.db import Directory, PathNode, Scan, transaction, utcnow
from disksprawl.errors import AppError
from disksprawl.schemas import FileInspectionIn


def target(client: TestClient, scan: int, path: str = "") -> dict[str, object]:
    finished = client.get(f"/api/scans/{scan}").json()["finished_at"]
    return {"scan_id": scan, "scan_finished_at": finished, "path": path}


def inspect(client: TestClient, directory: int, scan: int, path: str = ""):
    return client.post(f"/api/directories/{directory}/inspect-files", headers=WRITE,
                       json=target(client, scan, path))


def test_live_direct_files_only_and_no_inventory(client: TestClient, scan_root: Path,
                                                  tmp_path: Path) -> None:
    folder = scan_root / "media"
    write_tree(scan_root, {"root.txt": 3, "media": {"child": {"large": 900}, ".notes": 1}})
    directory = add_directory(client, scan_root, excludes=["*.skip"])
    scan = record(client, directory, {"": 800, "media": 700}, tmp_path)
    write_tree(folder, {"new.tar.gz": 45, "ignored.skip": 100})
    (folder / "link").symlink_to(folder / "child" / "large")
    os.mkfifo(folder / "pipe")
    start = utcnow()
    response = inspect(client, directory, scan, "media")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["mounted_path"] == str(folder)
    assert start <= datetime.fromisoformat(result["inspected_at"]) <= utcnow()
    assert result["measure"] == "apparent" and result["error_count"] == 0
    assert [(f["name"], f["size"], f["extension"]) for f in result["files"]] == [
        ("new.tar.gz", 45, "gz"), (".notes", 1, None),
    ]
    first = result["files"][0]
    assert first["can_copy"]
    assert datetime.fromisoformat(first["modified_at"]) == datetime.fromtimestamp(
        (folder / first["name"]).stat().st_mtime, UTC
    )
    (folder / first["name"]).unlink()
    assert [f["name"] for f in inspect(client, directory, scan, "media").json()["files"]] == [".notes"]
    assert [f["name"] for f in inspect(client, directory, scan).json()["files"]] == ["root.txt"]
    with client.app.state.sessions() as db:
        assert list(db.scalars(select(Scan.id))) == [scan]
        assert set(db.scalars(select(PathNode.name))) == {"", "media"}
    assert not list(client.app.state.settings.logs_dir.rglob("*.log"))


def test_bounded_ranking_and_hard_link_aliases(client: TestClient, scan_root: Path,
                                                tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # Many ties across the cutoff. A late alias can displace an earlier winner.
    sizes = {f"clip-{i:04}.mov": i % 13 for i in range(1500)}
    write_tree(scan_root, sizes)
    (scan_root / "a.mov").hardlink_to(scan_root / "clip-1494.mov")
    sizes["a.mov"] = sizes.pop("clip-1494.mov")
    (scan_root / "z.mov").hardlink_to(scan_root / "clip-0012.mov")
    (scan_root / "b.mov").hardlink_to(scan_root / "clip-0012.mov")
    sizes["b.mov"] = sizes.pop("clip-0012.mov")
    directory = add_directory(client, scan_root)
    scan = record(client, directory, {"": 1000}, tmp_path)
    expected = sorted(sizes, key=lambda name: (-sizes[name], name))[:100]
    real = os.scandir
    for reverse in (False, True):
        @contextmanager
        def listing(fd, descending=reverse):
            with real(fd) as entries:
                yield iter(sorted(entries, key=lambda entry: entry.name, reverse=descending))

        monkeypatch.setattr(inspection.os, "scandir", listing)
        files = inspect(client, directory, scan).json()["files"]
        assert [file["name"] for file in files] == expected


def test_disk_size_and_escaped_name_collisions(client: TestClient, scan_root: Path,
                                                tmp_path: Path) -> None:
    raw = scan_root / os.fsdecode(b"\xff.bin")
    literal = scan_root / r"\xff.bin"
    raw.write_bytes(b"one")
    literal.write_bytes(b"two")
    with (scan_root / "sparse").open("wb") as file:
        file.truncate(100_000_000)
    directory = add_directory(client, scan_root, measure="disk")
    scan = record(client, directory, {"": 1000}, tmp_path)
    result = inspect(client, directory, scan).json()
    assert result["measure"] == "disk"
    files = {file["name"]: file for file in result["files"]}
    assert files[literal.name]["can_copy"]
    assert not files[r"\xff.bin (2)"]["can_copy"]
    assert files[r"\xff.bin (2)"]["extension"] == "bin"
    assert files["sparse"]["size"] == (scan_root / "sparse").stat().st_blocks * 512


def test_only_the_current_mapped_path_is_eligible(client: TestClient, scan_root: Path,
                                                   tmp_path: Path) -> None:
    write_tree(scan_root, {"old": {}, "new": {}, "small": {}})
    directory = add_directory(client, scan_root)
    old = record(client, directory, {"": 1, "old": 1}, tmp_path)
    latest = record(client, directory, {"": 2, "new": 2}, tmp_path)
    url = f"/api/directories/{directory}/inspect-files"
    assert client.post(url, json=target(client, latest)).status_code == 403
    for path in (str(scan_root), "..", "new/..", "./new", "new/", "new//child", "\0"):
        assert inspect(client, directory, latest, path).status_code == 422
    assert inspect(client, directory, old, "old").json()["code"] == "inspection_stale"
    for path in ("old", "small"):
        assert inspect(client, directory, latest, path).status_code == 404
    assert inspect(client, directory, latest, "new").json()["files"] == []
    with transaction(client.app.state.sessions) as db:
        db.get(Directory, directory).updated_at = utcnow()
    assert inspect(client, directory, latest).json()["code"] == "inspection_stale"


def test_old_selection_cannot_inspect_a_replacement_directory(
    client: TestClient, scan_root: Path, tmp_path: Path,
) -> None:
    write_tree(scan_root, {"first": {}, "second": {"sample.txt": 12}})
    first = add_directory(client, scan_root / "first")
    selection = target(client, record(client, first, {"": 0}, tmp_path))
    url = f"/api/directories/{first}"
    assert client.delete(url, headers=WRITE).status_code == 204
    second = add_directory(client, scan_root / "second")
    scan = record(client, second, {"": 12}, tmp_path)
    assert client.post(f"{url}/inspect-files", json=selection, headers=WRITE).status_code in (404, 409)
    assert inspect(client, second, scan).json()["files"][0]["name"] == "sample.txt"


def test_unavailable_excluded_and_ambiguous_folders(client: TestClient, scan_root: Path,
                                                    tmp_path: Path) -> None:
    base = scan_root / "media"
    write_tree(base, {"hidden": {"child": {}}, r"\xff": {}, "M\ufffd": {}, "real": {"file": 1}})
    (base / "alias").symlink_to(base / "real")
    (base / "outside").symlink_to(tmp_path)
    directory = add_directory(client, base, excludes=["hid*"])
    unavailable = ["hidden", "hidden/child", r"\xff", "M\ufffd", "alias", "outside", "missing"]
    scan = record(client, directory, {"": 100} | dict.fromkeys(unavailable, 1), tmp_path)
    for path in unavailable:
        assert inspect(client, directory, scan, path).json()["code"] == "inspection_unavailable"
    base.rename(scan_root / "moved")
    base.symlink_to(scan_root / "moved")
    assert inspect(client, directory, scan).json()["code"] == "inspection_unavailable"


def test_device_boundary_is_relative_to_the_directory(client: TestClient, scan_root: Path,
                                                       tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    write_tree(scan_root, {"media": {"nested": {"file": 1}, "direct": 1}})
    directory = add_directory(client, scan_root / "media")
    scan = record(client, directory, {"": 2, "nested": 1}, tmp_path)
    fstat = os.fstat
    inode = (scan_root / "media").stat().st_ino

    def mounted(fd):
        info = fstat(fd)
        if info.st_ino != inode:
            return info
        fields = list(info)
        fields[2] += 1  # Simulate a different st_dev on the configured directory.
        return os.stat_result(fields)

    monkeypatch.setattr(os, "fstat", mounted)
    assert inspect(client, directory, scan, "nested").status_code == 404
    assert inspect(client, directory, scan).json()["files"] == []
    with transaction(client.app.state.sessions) as db:
        db.get(Directory, directory).one_filesystem = False
    assert inspect(client, directory, scan, "nested").json()["files"][0]["name"] == "file"


@pytest.mark.skipif(running_as_root(), reason="root reads unreadable folders")
def test_permission_denied_is_not_empty(client: TestClient, scan_root: Path, tmp_path: Path):
    folder = scan_root / "private"
    folder.mkdir()
    directory = add_directory(client, scan_root)
    scan = record(client, directory, {"": 2, "private": 2}, tmp_path)
    folder.chmod(0)
    response = inspect(client, directory, scan, "private")
    assert response.status_code == 403 and response.json()["code"] == "inspection_denied"


def test_partial_listing_keeps_readable_files_only(client: TestClient, scan_root: Path,
                                                    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                    caplog: pytest.LogCaptureFixture):
    write_tree(scan_root, {"visible": 10, "vanished": 20})
    directory = add_directory(client, scan_root)
    scan = record(client, directory, {"": 30}, tmp_path)
    real = os.scandir

    @contextmanager
    def listing(fd):
        def changing():
            with real(fd) as entries:
                for entry in entries:
                    if entry.name == "vanished":
                        os.unlink(entry.name, dir_fd=fd)
                    yield entry
            raise OSError("listing interrupted")
        yield changing()

    monkeypatch.setattr(inspection.os, "scandir", listing)
    response = inspect(client, directory, scan)
    assert response.json()["error_count"] == 2
    assert [f["name"] for f in response.json()["files"]] == ["visible"]
    assert "vanished" not in response.text + caplog.text


def test_disconnect_stops_listing_and_releases_slot(client: TestClient, scan_root: Path,
                                                    tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    directory = add_directory(client, scan_root)
    scan = record(client, directory, {"": 1}, tmp_path)
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(inspection, "_slots", slots)
    with slots:
        assert inspect(client, directory, scan).json()["code"] == "inspection_busy"
    selection = FileInspectionIn.model_validate(target(client, scan))
    started = threading.Event()
    stopped = threading.Event()
    original = inspection.read_files

    def read(root, config, path, event):
        nonlocal stopped
        stopped = event
        return original(root, config, path, event)

    @contextmanager
    def listing(fd):
        def blocked():
            started.set()
            assert stopped.wait(5)
            yield None  # Cancellation must be noticed before stat.
        yield blocked()

    async def disconnect():
        assert await asyncio.to_thread(started.wait, 5)
        return {"type": "http.disconnect"}

    monkeypatch.setattr(inspection, "read_files", read)
    monkeypatch.setattr(inspection.os, "scandir", listing)
    request = Request({"type": "http", "app": client.app}, receive=disconnect)
    with pytest.raises(AppError, match="inspection_cancelled"):
        asyncio.run(api.inspect_files(directory, selection, request))
    assert slots.acquire(blocking=False)


def test_an_edit_during_inspection_discards_the_result(client: TestClient, scan_root: Path,
                                                       tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    directory = add_directory(client, scan_root)
    scan = record(client, directory, {"": 1}, tmp_path)
    original = inspection.read_files

    def change(*args):
        result = original(*args)
        with transaction(client.app.state.sessions) as db:
            db.get(Directory, directory).updated_at = utcnow()
        return result

    monkeypatch.setattr(inspection, "read_files", change)
    assert inspect(client, directory, scan).json()["code"] == "inspection_stale"
