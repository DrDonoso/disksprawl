"""Selecting the maps to keep and deleting expired maps in small batches.

A large directory keeps millions of folder rows, and SQLite has a single writer: deleting them in
one transaction would make every other write (a sign-in, "Scan now", the scheduler, the scan queue)
wait for it, and fail after the busy timeout. Each batch is a short transaction of its own.
"""

import hashlib
import json
from datetime import date, datetime, timedelta
from typing import Any, NamedTuple, cast

from sqlalchemy import CursorResult, delete, func, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from .db import Directory, Favorite, Scan, ScanEntry, transaction, utcnow
from .errors import AppError
from .schemas import RetainedScanOut, RetentionPreviewOut, RetentionReason

BATCH = 20_000


class Policy(NamedTuple):
    recent: int
    weeks: int = 0
    months: int = 0

    @classmethod
    def from_settings(cls, values: dict[str, int]) -> "Policy":
        return cls(values["keep_scans"], values["keep_weeks"], values["keep_months"])


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def month(day: date) -> int:
    return day.year * 12 + day.month


def maps(
    db: Session, directory_id: int, policy: Policy, now: datetime, *, unpin: int | None = None
) -> list[RetainedScanOut]:
    """All available maps, newest first. `now` is in the server's zone.

    Rank before filtering out summaries: expanding a window can't make a much older pin
    the latest scan in a period whose actual last scan already lost its map.
    """
    order = (Scan.finished_at.desc(), Scan.id.desc())
    ranked = select(
        Scan.id, Scan.finished_at, Scan.total_bytes, Scan.has_detail, Scan.pin_name,
        func.row_number().over(order_by=order).label("position"),
        func.lag(Scan.finished_at, type_=Scan.finished_at.type).over(order_by=order).label("newer"),
    ).where(
        Scan.directory_id == directory_id, Scan.status == "completed", Scan.finished_at.is_not(None)
    ).subquery()
    rows = db.execute(
        select(ranked).where(ranked.c.has_detail.is_(True)).order_by(ranked.c.position)
    )
    current_week, current_month = monday(now.date()), month(now.date())
    result = []
    for row in rows:
        day = row.finished_at.astimezone(now.tzinfo).date()
        newer = row.newer.astimezone(now.tzinfo).date() if row.newer else None
        weeks = (current_week - monday(day)).days // 7
        months = current_month - month(day)
        reasons: list[RetentionReason] = []
        if row.position <= policy.recent:
            reasons.append("recent")
        if 0 < weeks <= policy.weeks and (newer is None or monday(newer) != monday(day)):
            reasons.append("weekly")
        if 0 < months <= policy.months and (newer is None or month(newer) != month(day)):
            reasons.append("monthly")
        name = None if row.id == unpin else row.pin_name
        if name is not None:
            reasons.append("pinned")
        result.append(RetainedScanOut(
            id=row.id, directory_id=directory_id, finished_at=row.finished_at,
            total_bytes=row.total_bytes, pin_name=name, reasons=reasons,
        ))
    return result


Losses = dict[int, list[int]]


class Change(NamedTuple):
    expired: Losses
    preview: RetentionPreviewOut

    def confirm(self, db: Session, confirmation: str | None) -> None:
        if confirmation != self.preview.confirmation:
            raise AppError("retention_confirmation_required", 409)
        hide(db, self.expired)


def change(
    db: Session, before: Policy, after: Policy, now: datetime, unpin: Scan | None = None
) -> Change:
    if unpin is not None:
        directories = [unpin.directory_id]
    elif before != after:
        directories = list(db.scalars(select(Directory.id).order_by(Directory.id)))
    else:
        return Change({}, RetentionPreviewOut(count=0, confirmation=None))
    expired: Losses = {}
    identities = []
    target = unpin.id if unpin is not None else None
    for directory_id in directories:
        for scan in maps(db, directory_id, after, now, unpin=target):
            if not scan.reasons and (target is None or scan.id == target):
                expired.setdefault(directory_id, []).append(scan.id)
                identities.append((directory_id, scan.id, scan.finished_at.isoformat()))
    confirmation = None
    if identities:
        # A count alone could approve losing different maps. Even IDs can be reused after
        # directory removal, so include the completion times as well.
        snapshot = json.dumps([before, after, unpin.pin_name if unpin else None, identities])
        confirmation = hashlib.sha256(snapshot.encode()).hexdigest()
    return Change(expired, RetentionPreviewOut(count=len(identities), confirmation=confirmation))


def pin_target(db: Session, scan_id: int) -> Scan:
    scan = db.get(Scan, scan_id)
    if scan is None:
        raise AppError("scan_not_found", 404)
    if scan.status != "completed" or scan.finished_at is None:
        raise AppError("scan_not_completed", 409)
    if not scan.has_detail:
        raise AppError("scan_without_detail", 409)
    return scan


def delete_in_batches(
    sessions: sessionmaker[Session], statement: str, params: dict[str, object], batch: int
) -> int:
    """Runs `DELETE … WHERE rowid IN (SELECT … LIMIT :batch)` until a batch is not full."""
    total = 0
    while True:
        with transaction(sessions) as db:
            result = db.execute(text(statement), {**params, "batch": batch})
            deleted = cast("CursorResult[Any]", result).rowcount
        total += deleted
        if deleted < batch:
            return total


def delete_entries(sessions: sessionmaker[Session], scan_id: int, batch: int | None = None) -> None:
    delete_in_batches(
        sessions,
        "DELETE FROM scan_entries WHERE rowid IN "
        "(SELECT rowid FROM scan_entries WHERE scan_id = :scan LIMIT :batch)",
        {"scan": scan_id},
        batch or BATCH,
    )


def delete_orphan_paths(
    sessions: sessionmaker[Session], directory_id: int, batch: int | None = None
) -> None:
    """Deletes the folders no stored scan has any more. A child always has a higher id than its
    parent (it is stored after it), so deleting the highest ids first never cascades."""
    delete_in_batches(
        sessions,
        "DELETE FROM paths WHERE id IN (SELECT p.id FROM paths AS p"
        " WHERE p.directory_id = :directory"
        " AND NOT EXISTS (SELECT 1 FROM scan_entries AS e WHERE e.path_id = p.id)"
        " ORDER BY p.id DESC LIMIT :batch)",
        {"directory": directory_id},
        batch or BATCH,
    )


def hide(db: Session, expired: Losses) -> None:
    """Commit the loss of detail with the policy change, before deleting any folder rows."""
    for ids in expired.values():
        db.execute(update(Scan).where(Scan.id.in_(ids)).values(has_detail=False))


def cleanup(sessions: sessionmaker[Session], expired: Losses, batch: int | None = None) -> None:
    for directory_id, ids in expired.items():
        for scan_id in ids:
            delete_entries(sessions, scan_id, batch)
        delete_orphan_paths(sessions, directory_id, batch)


def prune(
    sessions: sessionmaker[Session], directory_id: int, policy: Policy, batch: int | None = None,
    *, now: datetime | None = None, recover: bool = False,
) -> int:
    """Automatic expiry, under the scanner's storage lock. Return the number newly hidden."""
    with sessions() as db:
        expired = [s.id for s in maps(db, directory_id, policy, now or utcnow()) if not s.reasons]
        # A restart can leave entries hidden but only partly removed.
        pending = []
        if recover:
            pending = list(db.scalars(select(Scan.id).where(
                Scan.directory_id == directory_id, Scan.has_detail.is_(False),
                select(ScanEntry.scan_id).where(ScanEntry.scan_id == Scan.id).exists(),
            )))
    if expired:
        with transaction(sessions) as db:
            hide(db, {directory_id: expired})
    if expired or pending:
        cleanup(sessions, {directory_id: pending + expired}, batch)
    return len(expired)


def unfollow(sessions: sessionmaker[Session], favorite_id: int) -> None:
    """Remove only the extra measurements, never the scans from which they came."""
    delete_in_batches(
        sessions,
        "DELETE FROM folder_measurements WHERE rowid IN (SELECT rowid FROM folder_measurements"
        " WHERE favorite_id = :favorite LIMIT :batch)",
        {"favorite": favorite_id},
        BATCH,
    )
    with transaction(sessions) as db:
        favorite = db.get(Favorite, favorite_id)
        if favorite is None:
            raise AppError("favorite_not_found", 404)
        db.delete(favorite)


def delete_directory(
    sessions: sessionmaker[Session], directory_id: int, batch: int | None = None
) -> None:
    """Deletes everything stored about a directory, its largest tables first, in batches."""
    with transaction(sessions) as db:
        db.execute(update(Scan).where(Scan.directory_id == directory_id).values(
            has_detail=False, pin_name=None,
        ))
    with sessions() as db:
        scan_ids = db.scalars(select(Scan.id).where(Scan.directory_id == directory_id)).all()
    for scan_id in scan_ids:
        delete_entries(sessions, scan_id, batch)
    for statement in (
        "DELETE FROM folder_measurements WHERE rowid IN (SELECT rowid FROM folder_measurements"
        " WHERE favorite_id IN (SELECT id FROM favorites WHERE directory_id = :directory)"
        " LIMIT :batch)",
        "DELETE FROM favorites WHERE id IN (SELECT id FROM favorites"
        " WHERE directory_id = :directory LIMIT :batch)",
        "DELETE FROM paths WHERE id IN (SELECT id FROM paths WHERE directory_id = :directory"
        " ORDER BY id DESC LIMIT :batch)",
        "DELETE FROM capacity_samples WHERE id IN (SELECT id FROM capacity_samples"
        " WHERE directory_id = :directory LIMIT :batch)",
        "DELETE FROM scans WHERE id IN (SELECT id FROM scans WHERE directory_id = :directory"
        " LIMIT :batch)",
    ):
        delete_in_batches(sessions, statement, {"directory": directory_id}, batch or BATCH)
    with transaction(sessions) as db:
        db.execute(delete(Directory).where(Directory.id == directory_id))
