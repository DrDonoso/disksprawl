"""Live, direct-file metadata only. Nothing from an inspection goes through the scan queue."""

import os
import posixpath
import re
import stat
import threading
from bisect import insort
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from . import paths
from .db import utcnow
from .engines.common import Excluder, display_name, entry_size, unique_name
from .errors import AppError
from .schemas import MAX_INSPECTED_FILES, DirectoryOut, FileInspectionOut, InspectedFileOut

# A disconnected request may still be blocked inside a NAS system call. Only the worker
# releases its slot, so repeated cancellations cannot exhaust the API's thread pool.
_slots = threading.BoundedSemaphore(4)


@dataclass(order=True)
class _File:
    negative_size: int
    name: str
    raw: bytes
    identity: tuple[int, int] | None = field(compare=False)
    modified_at: datetime = field(compare=False)

    @property
    def can_copy(self) -> bool:
        return self.name.encode() == self.raw


def _largest(
    entries: Iterator[os.DirEntry[str]], directory: DirectoryOut, device: int | None,
    excluded: Excluder, check: Callable[[], None],
) -> tuple[list[InspectedFileOut], int]:
    top: list[_File] = []
    kept: dict[tuple[int, int], _File] = {}
    errors = denied = 0
    while True:
        check()
        try:
            entry = next(entries)
        except StopIteration:
            break
        except OSError:
            if not top:
                raise
            errors += 1
            break
        check()
        if excluded(entry.name):
            continue
        try:
            info = entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or (device is not None and info.st_dev != device):
                continue
            size = entry_size(info, directory.measure)
            if len(top) == MAX_INSPECTED_FILES and size < -top[-1].negative_size:
                continue
            modified = datetime.fromtimestamp(info.st_mtime, UTC)
        except (OSError, OverflowError, ValueError) as error:
            errors += 1
            denied += isinstance(error, PermissionError)
            continue

        raw = os.fsencode(entry.name)
        identity = (info.st_dev, info.st_ino) if info.st_nlink > 1 else None
        item = _File(-size, display_name(raw), raw, identity, modified)
        # Only the winners need an inode index: a discarded name can never beat a later
        # cutoff, but a better alias can still enter. Neither collection grows past the cap.
        previous = kept.get(identity) if identity is not None else None
        if previous is not None:
            if item >= previous:
                continue
            top.remove(previous)
        elif len(top) == MAX_INSPECTED_FILES:
            if item >= top[-1]:
                continue
            evicted = top.pop().identity
            if evicted is not None:
                del kept[evicted]
        insort(top, item)
        if identity is not None:
            kept[identity] = item

    if not top and denied and denied == errors:
        raise AppError("inspection_denied", 403)
    # Reserve the exact names first: an escaped byte can look like a literal backslash escape.
    taken = {item.name for item in top if item.can_copy}
    files = []
    for item in top:
        name = item.name if item.can_copy else unique_name(item.name, taken)
        taken.add(name)
        files.append(InspectedFileOut(
            name=name, extension=posixpath.splitext(item.name)[1][1:] or None,
            size=-item.negative_size, modified_at=item.modified_at, can_copy=item.can_copy,
        ))
    return files, errors


def read_files(
    scan_root: Path, directory: DirectoryOut, path: str, stopped: threading.Event
) -> FileInspectionOut:
    def check() -> None:
        if stopped.is_set():
            raise AppError("inspection_cancelled", 409)

    excluded = Excluder(directory.excludes)
    # Stored folder labels can be lossy (escaped bytes, or gdu's replacement character).
    # Never guess their bytes or accidentally open a literal sibling with the same label.
    if re.search(r"\\x[89a-fA-F][0-9a-fA-F]|\ufffd", path) or (
        path and any(excluded(part) for part in path.split("/"))
    ):
        raise AppError("inspection_unavailable", 404)
    check()
    if not _slots.acquire(blocking=False):
        raise AppError("inspection_busy", 429)
    try:
        with paths.inspection_folder(
            scan_root, directory.path, path, directory.one_filesystem, check
        ) as (fd, device), os.scandir(fd) as entries:
            files, errors = _largest(entries, directory, device, excluded, check)
        check()
        return FileInspectionOut(
            mounted_path=posixpath.join(directory.path, path) if path else directory.path,
            measure=directory.measure, inspected_at=utcnow(), files=files, error_count=errors,
        )
    except PermissionError:
        raise AppError("inspection_denied", 403) from None
    except (FileNotFoundError, NotADirectoryError):
        raise AppError("inspection_unavailable", 404) from None
    except OSError:
        raise AppError("inspection_unavailable", 503) from None
    finally:
        _slots.release()
