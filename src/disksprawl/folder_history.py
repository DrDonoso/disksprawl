"""Subfolder sizes from retained maps and the measurements saved for favorites."""

from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta
from math import ceil

from sqlalchemy import insert, select
from sqlalchemy.orm import Session, load_only

from . import growth, queries
from .db import Directory, Favorite, FolderMeasurement, Scan, ScanEntry, utcnow
from .errors import AppError
from .schemas import (
    FavoriteIn,
    FavoriteOut,
    FavoriteSummaryOut,
    FolderChangeOut,
    FolderHistoryOut,
    FolderPointOut,
)

SPARKLINE_POINTS = 24


def _favorite(db: Session, directory_id: int, path: str) -> Favorite | None:
    return db.scalar(select(Favorite).where(
        Favorite.directory_id == directory_id, Favorite.path == path,
    ))


def _entries(db: Session, directory_id: int, path: str) -> dict[int, int]:
    node = queries.lookup_path(db, directory_id, path)
    if node is None:
        return {}
    rows = db.execute(
        select(ScanEntry.scan_id, ScanEntry.size).join(Scan).where(
            ScanEntry.path_id == node, Scan.directory_id == directory_id,
            Scan.status == "completed", Scan.has_detail.is_(True),
        )
    )
    return {scan_id: size for scan_id, size in rows}


def follow(db: Session, body: FavoriteIn) -> FavoriteOut:
    queries.get_directory(db, body.directory_id)
    row = _favorite(db, body.directory_id, body.path)
    if row is None:
        sizes = _entries(db, body.directory_id, body.path)
        if not sizes:
            raise AppError("folder_not_stored", fields={"path": "folder_not_stored"})
        row = Favorite(**body.model_dump())
        db.add(row)
        db.flush()
        db.execute(insert(FolderMeasurement), [
            {"favorite_id": row.id, "scan_id": scan, "size": size} for scan, size in sizes.items()
        ])
    return FavoriteOut.model_validate(row)


def _scans(db: Session, directory_id: int, since: datetime) -> Sequence[Scan]:
    # The recent scans list has a limit and includes error samples. Neither belongs in a chart.
    return db.scalars(
        select(Scan).options(load_only(
            Scan.id, Scan.finished_at, Scan.started_at, Scan.status, Scan.error_count,
            Scan.total_bytes, Scan.options, Scan.has_detail,
        )).where(Scan.directory_id == directory_id, Scan.finished_at >= since)
        .order_by(Scan.finished_at.desc(), Scan.id.desc())
    ).all()


def _measurements(
    db: Session, since: datetime, favorite_id: int | None = None,
) -> dict[int, dict[int, int]]:
    query = select(
        FolderMeasurement.favorite_id, FolderMeasurement.scan_id, FolderMeasurement.size,
    ).join(Scan).where(Scan.finished_at >= since)
    if favorite_id is not None:
        query = query.where(FolderMeasurement.favorite_id == favorite_id)
    sizes: dict[int, dict[int, int]] = defaultdict(dict)
    for folder, scan, size in db.execute(query.execution_options(yield_per=1000)):
        sizes[folder][scan] = size
    return sizes


def _points(
    directory: Directory, scans: Sequence[Scan], sizes: dict[int, int],
    entries: dict[int, int] | None = None,
) -> list[FolderPointOut]:
    """Walk backwards: missing readings leave gaps, but a settings change ends the period."""
    if entries is None:
        # Every saved measurement came from that exact entry while the map was available.
        entries = sizes
    points = []
    reference = None
    incompatible = False
    for scan in scans:
        if scan.finished_at is None:
            continue
        detailed = scan.has_detail and scan.id in entries
        size = entries[scan.id] if detailed else sizes.get(scan.id)
        point = FolderPointOut(
            scan_id=scan.id, finished_at=scan.finished_at, size=size, openable=detailed, status="ok",
        )
        if scan.status != "completed" or scan.started_at is None or scan.total_bytes is None:
            point.status = "incomplete"
        else:
            reference = reference or scan
            incompatible = (
                incompatible or scan.started_at < directory.updated_at
                or not growth.compatible(scan, reference)
            )
            if scan.error_count:
                point.status = "incomplete"
            elif size is None:
                point.status = "missing_folder" if scan.has_detail else "missing_detail"
            elif incompatible:
                point.status = "incompatible"
        points.append(point)
    points.reverse()
    return points


def _change(points: list[FolderPointOut]) -> FolderChangeOut | None:
    first = next((p for p in points if p.status == "ok"), None)
    last = next((p for p in reversed(points) if p.status == "ok"), None)
    if first is None or last is None or first is last or first.size is None or last.size is None:
        return None
    return FolderChangeOut(
        from_finished_at=first.finished_at, to_finished_at=last.finished_at,
        delta=last.size - first.size,
    )


def history(db: Session, directory_id: int, path: str, days: int) -> FolderHistoryOut:
    directory = queries.get_directory(db, directory_id)
    favorite = _favorite(db, directory_id, path)
    since = utcnow() - timedelta(days=days)
    sizes = _measurements(db, since, favorite.id)[favorite.id] if favorite else {}
    points = _points(
        directory, _scans(db, directory_id, since), sizes, _entries(db, directory_id, path),
    )
    return FolderHistoryOut(
        path=path, favorite_id=favorite.id if favorite else None, points=points, change=_change(points),
    )


def _sparkline(points: list[FolderPointOut]) -> list[int | None]:
    """Keep both ends and indicate gaps even when reducing a busy period to a small preview."""
    values = [p.size if p.status == "ok" else None for p in points]
    while values and values[-1] is None:
        values.pop()
    start = next((i for i, size in enumerate(values) if size is not None), len(values))
    values = values[start:]
    if len(values) <= SPARKLINE_POINTS:
        return values
    step = ceil((len(values) - 1) / (SPARKLINE_POINTS - 1))
    result = values[:1]
    for index in range(1, len(values), step):
        group = values[index:index + step]
        if None in group:
            result.append(None)
        if group[-1] is not None:
            result.append(group[-1])
    return result


def favorites(db: Session, days: int) -> list[FavoriteSummaryOut]:
    rows = db.execute(select(Favorite, Directory).join(Directory).order_by(Favorite.id)).all()
    if not rows:
        return []
    since = utcnow() - timedelta(days=days)
    sizes = _measurements(db, since)
    scans: dict[int, Sequence[Scan]] = {}
    items = []
    for favorite, directory in rows:
        if directory.id not in scans:
            scans[directory.id] = _scans(db, directory.id, since)
        saved = sizes[favorite.id]
        points = _points(directory, scans[directory.id], saved)
        latest = next((p for p in reversed(points) if p.size is not None), None)
        if latest is None:
            older = db.execute(
                select(Scan, FolderMeasurement.size).join(FolderMeasurement)
                .where(FolderMeasurement.favorite_id == favorite.id, Scan.finished_at < since)
                .order_by(Scan.finished_at.desc(), Scan.id.desc()).limit(1)
            ).first()
            if older is not None:
                scan, size = older
                latest = _points(directory, [scan], {scan.id: size})[0]
        items.append(FavoriteSummaryOut(
            id=favorite.id, directory_id=directory.id, directory_name=directory.name,
            path=favorite.path, latest=latest, change=_change(points), sparkline=_sparkline(points),
        ))
    return items
