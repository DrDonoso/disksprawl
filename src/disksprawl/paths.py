"""Directories live inside SCAN_ROOT: paths are checked after resolving symbolic links, so a link
inside /data can never lead the scanner or the folder picker anywhere else."""

import os
import posixpath
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from .errors import AppError

MAX_BROWSE_ENTRIES = 2000


def is_text(value: str) -> bool:
    """Whether a name is valid UTF-8 (Python keeps the other bytes of file names as surrogates)."""
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def normalize(path: str) -> str:
    """An absolute path without `.`, `..`, repeated or trailing slashes (lexically)."""
    if not path or "\0" in path or not path.startswith("/") or not is_text(path):
        raise AppError("path_invalid", fields={"path": "path_invalid"})
    return posixpath.normpath(path) if path != "/" else "/"


def inside(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def resolve(path: str, scan_root: Path) -> Path:
    """The real folder behind `path`, which must exist inside the scan root."""
    root = scan_root.resolve()
    try:
        real = Path(normalize(path)).resolve(strict=True)
    except (FileNotFoundError, NotADirectoryError):
        raise AppError("path_not_found", fields={"path": "path_not_found"}) from None
    except (OSError, RuntimeError):
        raise AppError("path_unreadable", fields={"path": "path_unreadable"}) from None
    if not inside(real, root):
        raise AppError("path_outside_root", fields={"path": "path_outside_root"})
    if not real.is_dir():
        raise AppError("path_not_directory", fields={"path": "path_not_directory"})
    return real


@contextmanager
def inspection_folder(
    scan_root: Path, directory: str, path: str, one_filesystem: bool, check: Callable[[], None]
) -> Iterator[tuple[int, int | None]]:
    """Open the mapped folder without following links, even if a component is replaced."""
    base = Path(directory)
    if not inside(base, scan_root):
        raise AppError("path_outside_root")
    flags = os.O_DIRECTORY | os.O_NOFOLLOW
    # Ancestors need only search permission. Open the final folder for listing separately.
    search = flags | getattr(os, "O_PATH", os.O_RDONLY)
    fd = os.open(scan_root, search)

    def descend(name: str) -> None:
        nonlocal fd
        check()
        if name in ("", ".", ".."):
            raise AppError("path_invalid")
        child = os.open(name, search, dir_fd=fd)
        os.close(fd)
        fd = child

    try:
        for part in base.relative_to(scan_root).parts:
            descend(part)
        device = os.fstat(fd).st_dev if one_filesystem else None
        if path:
            for part in path.split("/"):
                descend(part)
                if device is not None and os.fstat(fd).st_dev != device:
                    raise AppError("inspection_unavailable", 404)
        check()
        listing = os.open(".", flags | os.O_RDONLY, dir_fd=fd)
        try:
            yield listing, device
        finally:
            os.close(listing)
    finally:
        os.close(fd)


def browse(path: str | None, scan_root: Path) -> tuple[str, str | None, list[tuple[str, str]]]:
    """(folder, parent, [(name, path)…]) of the subfolders of a folder inside the scan root.

    Paths are shown as typed below the root (`/data/media`), never as their resolved targets.
    Folders whose name is not valid UTF-8 are left out: no request can name them, so they cannot
    be added as directories (their parent can, and its scans include them).
    """
    root_text = normalize(str(scan_root))
    folder = normalize(path) if path else root_text
    if not (folder == root_text or folder.startswith(root_text.rstrip("/") + "/")):
        raise AppError("path_outside_root", fields={"path": "path_outside_root"})
    real = resolve(folder, scan_root)
    entries: list[tuple[str, str]] = []
    try:
        with os.scandir(real) as listing:
            for entry in listing:
                if not is_text(entry.name):
                    continue
                try:
                    if not entry.is_dir(follow_symlinks=True):
                        continue
                    target = Path(entry.path).resolve(strict=True)
                except OSError:
                    continue
                if inside(target, scan_root.resolve()):
                    entries.append((entry.name, posixpath.join(folder, entry.name)))
    except PermissionError:
        raise AppError("path_unreadable", fields={"path": "path_unreadable"}) from None
    entries.sort(key=lambda item: (item[0].casefold(), item[0]))
    parent = None if folder == root_text else posixpath.dirname(folder)
    return folder, parent, entries[:MAX_BROWSE_ENTRIES]
