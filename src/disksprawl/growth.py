"""Folder limits evaluated against stored scans, both for previews and at scan completion."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from functools import cached_property

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from . import queries
from .db import Directory, GrowthRule, PushMessage, Scan, ScanEntry
from .errors import AppError
from .schemas import BYTE_UNITS, GrowthEvaluationOut, GrowthRuleIn, GrowthRuleOut


def compatible(before: Scan, after: Scan) -> bool:
    """The same measurement, mount boundary and exclusion set as in the explorer."""
    a, b = before.options, after.options
    return (
        all(key in a and a[key] == b.get(key) for key in ("measure", "one_filesystem"))
        and "excludes" in a and "excludes" in b
        and set(a["excludes"]) == set(b["excludes"])
    )


@dataclass
class Results:
    db: Session
    directory: Directory
    current: Scan | None

    @cached_property
    def previous(self) -> Scan | None:
        scan = self.current
        if scan is None or scan.finished_at is None:
            return None
        return self.db.scalar(
            select(Scan).where(
                Scan.directory_id == self.directory.id, Scan.status == "completed",
                (Scan.finished_at < scan.finished_at)
                | ((Scan.finished_at == scan.finished_at) & (Scan.id < scan.id)),
            ).order_by(Scan.finished_at.desc(), Scan.id.desc()).limit(1)
        )

    @cached_property
    def week(self) -> Scan | None:
        # As in the explorer: nearest to seven days earlier, within a day, newer on ties.
        # Choose the scan *before* checking its detail and errors; never silently substitute one.
        if self.current is None or self.current.finished_at is None:
            return None
        target = self.current.finished_at - timedelta(days=7)
        day = timedelta(days=1)
        return self.db.scalar(
            select(Scan).where(
                Scan.directory_id == self.directory.id, Scan.status == "completed",
                Scan.finished_at.between(target - day, target + day),
            ).order_by(
                func.abs(func.julianday(Scan.finished_at) - func.julianday(target)),
                Scan.finished_at.desc(), Scan.id.desc(),
            ).limit(1)
        )

    def size(self, scan: Scan, folder_id: int | None) -> int | None:
        if folder_id is None:
            return scan.total_bytes
        return self.db.scalar(select(ScanEntry.size).where(
            ScanEntry.scan_id == scan.id, ScanEntry.path_id == folder_id,
        ))

    def evaluate(self, rule: GrowthRuleIn) -> GrowthEvaluationOut:
        scan = self.current
        if scan is None:
            return GrowthEvaluationOut(status="no_scan")
        result = GrowthEvaluationOut(
            status="incomplete", scan_id=scan.id, finished_at=scan.finished_at,
        )
        if scan.status != "completed" or scan.error_count or scan.finished_at is None:
            return result
        baseline = self.week if rule.period == "week" else self.previous if rule.period else None
        if baseline is not None:
            result.from_scan_id = baseline.id
            result.from_finished_at = baseline.finished_at
        for item in (scan, baseline):
            if item is None:
                continue
            if item.error_count or item.total_bytes is None or item.started_at is None:
                return result
            if not item.has_detail:
                result.status = "missing_detail"
                return result
            # A scan does not store its root path. Don't compare across a directory edit.
            if item.started_at < self.directory.updated_at:
                result.status = "incompatible"
                return result
        if rule.period and baseline is None:
            result.status = "no_baseline"
            return result
        if baseline is not None and not compatible(baseline, scan):
            result.status = "incompatible"
            return result

        result.status = "missing_folder"
        if rule.path:
            result.folder_id = queries.lookup_path(self.db, rule.directory_id, rule.path)
            if result.folder_id is None:
                return result
        result.after = self.size(scan, result.folder_id)
        if result.after is None:
            return result
        value = result.after
        if baseline is not None:
            result.before = self.size(baseline, result.folder_id)
            if result.before is None:
                return result
            value -= result.before
        if rule.unit == "%":
            if not result.before:
                result.status = "zero_baseline"
                return result
            # Cross-multiply: rounding the percentage could change a strict boundary.
            exceeded = value * 100 > rule.amount * result.before
        else:
            exceeded = value > rule.amount * BYTE_UNITS[rule.unit]
        result.status = "exceeded" if exceeded else "within"
        return result

    def output(self, row: GrowthRule) -> GrowthRuleOut:
        rule = GrowthRuleIn.model_validate(row, from_attributes=True)
        return GrowthRuleOut(id=row.id, rule=rule, evaluation=self.evaluate(rule))


def latest(db: Session, directory_id: int) -> Results:
    directory = queries.get_directory(db, directory_id)
    scan = db.scalar(
        select(Scan).where(Scan.directory_id == directory_id, Scan.finished_at.is_not(None))
        .order_by(Scan.finished_at.desc(), Scan.id.desc()).limit(1)
    )
    return Results(db, directory, scan)


def rules(db: Session) -> list[GrowthRuleOut]:
    results: dict[int, Results] = {}
    items = []
    for row in db.scalars(select(GrowthRule).order_by(GrowthRule.id)):
        if row.directory_id not in results:
            results[row.directory_id] = latest(db, row.directory_id)
        items.append(results[row.directory_id].output(row))
    return items


def get_rule(db: Session, rule_id: int) -> GrowthRule:
    row = db.get(GrowthRule, rule_id)
    if row is None:
        raise AppError("growth_rule_not_found", 404)
    return row


def discard_pending(db: Session, rule_id: int) -> None:
    db.execute(delete(PushMessage).where(
        PushMessage.kind == "growth", PushMessage.payload["rule_id"].as_integer() == rule_id,
    ))


def save(db: Session, body: GrowthRuleIn, rule_id: int | None = None) -> GrowthRuleOut:
    row = get_rule(db, rule_id) if rule_id is not None else None
    results = latest(db, body.directory_id)
    if body.path and (row is None or (row.directory_id, row.path) != (body.directory_id, body.path)):
        folder = queries.lookup_path(db, body.directory_id, body.path)
        if folder is None or db.scalar(
            select(ScanEntry.scan_id).join(Scan).where(
                ScanEntry.path_id == folder, Scan.directory_id == body.directory_id,
                Scan.status == "completed", Scan.has_detail.is_(True),
            ).limit(1)
        ) is None:
            raise AppError("folder_not_stored", fields={"path": "folder_not_stored"})
    evaluation = results.evaluate(body)
    if row is None:
        row = GrowthRule(**body.model_dump())
        db.add(row)
    else:
        previous = GrowthRuleIn.model_validate(row, from_attributes=True)
        if previous == body:
            return GrowthRuleOut(id=row.id, rule=body, evaluation=evaluation)
        discard_pending(db, row.id)
        if previous.model_copy(update={"enabled": body.enabled}) != body or recovered(body, evaluation):
            row.breached = False
        for key, value in body.model_dump().items():
            setattr(row, key, value)
    # A save or resume never turns a scan already finished into a new event.
    row.last_scan_id = results.current.id if results.current is not None else 0
    db.flush()
    return GrowthRuleOut(id=row.id, rule=body, evaluation=evaluation)


def remove(db: Session, rule_id: int) -> None:
    row = get_rule(db, rule_id)
    discard_pending(db, row.id)
    db.delete(row)


def recovered(rule: GrowthRuleIn, result: GrowthEvaluationOut) -> bool:
    """Equality and unknown readings leave a size alert latched."""
    return (
        rule.condition == "size" and result.status == "within" and result.after is not None
        and result.after < rule.amount * BYTE_UNITS[rule.unit]
    )


def events(db: Session, scan: Scan) -> Iterator[tuple[int, GrowthEvaluationOut]]:
    """Advance the rule and queue the event in the same transaction as Scan.notified."""
    active = db.scalars(select(GrowthRule).where(
        GrowthRule.directory_id == scan.directory_id, GrowthRule.enabled.is_(True),
        GrowthRule.last_scan_id < scan.id,
    )).all()
    if not active:
        return
    results = Results(db, queries.get_directory(db, scan.directory_id), scan)
    for row in active:
        row.last_scan_id = scan.id
        rule = GrowthRuleIn.model_validate(row, from_attributes=True)
        evaluation = results.evaluate(rule)
        if row.breached:
            if recovered(rule, evaluation):
                row.breached = False
            continue
        if evaluation.status == "exceeded":
            row.breached = rule.condition == "size"
            yield row.id, evaluation
