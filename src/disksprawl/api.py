"""The HTTP API under /api. Every route but version and sign-in needs a session when a password
is configured; every write needs the same-origin checks of the security middleware."""

import asyncio
import threading
from contextlib import suppress
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import (
    cron,
    folder_history,
    growth,
    inspection,
    notifications,
    paths,
    queries,
    retention,
    scan_logs,
    settings_store,
)
from .auth import COOKIE, Auth, client_address, get_auth, require_session
from .config import Settings
from .db import Directory, Scan, transaction, utcnow
from .engines import EngineInfo
from .errors import AppError
from .notifications import Notifier
from .releases import ReleaseChecker
from .scanning import Scanner
from .scheduler import Scheduler
from .schemas import (
    AuthStatusOut,
    BrowseEntryOut,
    BrowseOut,
    CapacityHistoryOut,
    CronPreviewOut,
    DashboardOut,
    DiffOut,
    DirectoryIn,
    DirectoryListOut,
    DirectoryOut,
    DirectorySummaryOut,
    EngineListOut,
    EngineOut,
    FavoriteIn,
    FavoriteListOut,
    FavoriteOut,
    FileInspectionIn,
    FileInspectionOut,
    FolderHistoryOut,
    GrowthEvaluationOut,
    GrowthRuleIn,
    GrowthRuleListOut,
    GrowthRuleOut,
    LoginIn,
    OrderIn,
    PinIn,
    PinListOut,
    ProgressOut,
    PushConfigOut,
    PushEndpointIn,
    PushPreferencesIn,
    PushPreferencesOut,
    PushSubscriptionIn,
    QueueOut,
    RetainedScanListOut,
    RetentionPreviewOut,
    ScanListOut,
    ScanOut,
    SettingsIn,
    SettingsOut,
    SubfolderPath,
    TreeOut,
    VersionOut,
    VersionStatusOut,
    WhatsNewOut,
    WhatsNewSeenIn,
)

public = APIRouter(prefix="/api")
router = APIRouter(prefix="/api", dependencies=[Depends(require_session)])


def config(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def scanner(request: Request) -> Scanner:
    value: Scanner = request.app.state.scanner
    return value


def scheduler(request: Request) -> Scheduler:
    value: Scheduler = request.app.state.scheduler
    return value


def notifier(request: Request) -> Notifier:
    value: Notifier = request.app.state.notifier
    return value


def engines(request: Request) -> dict[str, EngineInfo]:
    found: dict[str, EngineInfo] = request.app.state.engines
    return found


def database(request: Request):  # noqa: ANN201 - a session generator for Depends
    with request.app.state.sessions() as session:
        yield session


DB = Annotated[Session, Depends(database)]


def map_snapshot(db: DB) -> Session:
    # sqlite3's legacy transaction mode does not start a read snapshot on SELECT.
    # Keep the detail check and every subsequent folder query on the same side of a prune.
    db.connection().exec_driver_sql("BEGIN")
    return db


MapDB = Annotated[Session, Depends(map_snapshot)]


def next_runs(request: Request, db: Session) -> dict[int, datetime | None]:
    jobs = scheduler(request)
    return {identifier: jobs.next_run(identifier) for identifier in db.scalars(select(Directory.id))}


def summary(request: Request, db: Session, directory_id: int) -> DirectorySummaryOut:
    found = queries.summaries(db, scanner(request), next_runs(request, db), directory_id)
    if not found:
        raise AppError("directory_not_found", 404)
    return found[0]


# Public


@public.get("/version", response_model=VersionOut)
def version(request: Request) -> VersionOut:
    settings = config(request)
    return VersionOut(version=settings.image_tag, build_date=settings.build_date)


@public.get("/auth/status", response_model=AuthStatusOut)
def auth_status(request: Request) -> AuthStatusOut:
    auth = get_auth(request)
    authenticated = not auth.enabled or auth.valid(request.cookies.get(COOKIE))
    return AuthStatusOut(enabled=auth.enabled, authenticated=authenticated)


@public.post("/auth/login", status_code=204, response_class=Response)
def login(body: LoginIn, request: Request, response: Response) -> None:
    auth: Auth = get_auth(request)
    if not auth.enabled:
        raise AppError("auth_disabled", 409)
    client = client_address(request)
    retry = auth.limiter.retry_after(client)
    if retry is not None:
        raise AppError("too_many_attempts", 429, headers={"Retry-After": str(retry)})
    if not auth.password_matches(body.password):
        auth.limiter.failed(client)
        raise AppError("invalid_password", 401)
    auth.limiter.succeeded(client)
    value, expires_at = auth.create()
    response.set_cookie(
        COOKIE,
        value,
        max_age=int((expires_at - utcnow()).total_seconds()),
        httponly=True,
        samesite="strict",
        secure=auth.secure,
        path="/",
    )


@public.post("/auth/logout", status_code=204, response_class=Response)
def logout(request: Request, response: Response) -> None:
    get_auth(request).revoke(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, path="/", httponly=True, samesite="strict")


# Release check (unlike the public version probe, this can contact GitHub).


@router.get("/version/status", response_model=VersionStatusOut)
async def version_status(request: Request) -> VersionStatusOut:
    checker: ReleaseChecker = request.app.state.releases
    return await checker.status()


# Engines, folders and schedules


@router.get("/engines", response_model=EngineListOut)
def list_engines(request: Request) -> EngineListOut:
    return EngineListOut(
        items=[
            EngineOut(
                id=info.id,
                available=info.available,
                version=info.version,
                max_threads=info.max_threads,
                progress=info.progress,
            )
            for info in engines(request).values()
        ]
    )


@router.get("/browse", response_model=BrowseOut)
def browse(request: Request, path: Annotated[str | None, Query(max_length=4096)] = None) -> BrowseOut:
    settings = config(request)
    folder, parent, entries = paths.browse(path, settings.scan_root)
    return BrowseOut(
        root=paths.normalize(str(settings.scan_root)),
        path=folder,
        parent=parent,
        entries=[BrowseEntryOut(name=name, path=entry) for name, entry in entries],
    )


@router.get("/cron/preview", response_model=CronPreviewOut)
def cron_preview(
    request: Request, expression: Annotated[str, Query(max_length=cron.MAX_LENGTH)]
) -> CronPreviewOut:
    settings = config(request)
    normalized = cron.normalize(expression, settings.zone)
    if normalized is None:
        raise AppError("invalid_cron", fields={"cron": "invalid_cron"})
    return CronPreviewOut(
        expression=normalized,
        timezone=settings.tz,
        next_runs=cron.next_runs(normalized, settings.zone),
    )


# Directories


def validated(request: Request, db: Session, body: DirectoryIn, current: int | None) -> DirectoryIn:
    settings = config(request)
    path = paths.normalize(body.path)
    paths.resolve(path, settings.scan_root)
    duplicate = db.scalar(select(Directory.id).where(Directory.path == path))
    if duplicate is not None and duplicate != current:
        raise AppError("duplicate_path", 409, fields={"path": "duplicate_path"})
    engine = engines(request).get(body.engine)
    if engine is None or not engine.available:
        raise AppError("engine_unavailable", fields={"engine": "engine_unavailable"})
    threads = 1 if engine.max_threads == 1 else body.threads
    if threads > engine.max_threads:
        raise AppError("threads_out_of_range", fields={"threads": "threads_out_of_range"})
    return body.model_copy(
        update={"path": path, "threads": threads, "cron": cron.normalize(body.cron, settings.zone)}
    )


@router.get("/directories", response_model=DirectoryListOut)
def list_directories(request: Request, db: DB) -> DirectoryListOut:
    return DirectoryListOut(items=queries.summaries(db, scanner(request), next_runs(request, db)))


@router.get("/dashboard", response_model=DashboardOut)
def dashboard(db: DB) -> DashboardOut:
    return queries.dashboard(db)


@router.post("/directories", response_model=DirectorySummaryOut, status_code=201)
def create_directory(body: DirectoryIn, request: Request) -> DirectorySummaryOut:
    with transaction(request.app.state.sessions) as db:
        clean = validated(request, db, body, None)
        position = (db.scalar(select(func.max(Directory.position))) or 0) + 1
        directory = Directory(**clean.model_dump(), position=position)
        db.add(directory)
        db.flush()
        scheduler(request).sync(directory)
        directory_id = directory.id
    scheduler(request).measure_directory(directory_id)
    with request.app.state.sessions() as db:
        return summary(request, db, directory_id)


@router.put("/directories/order", response_model=DirectoryListOut)
def order_directories(body: OrderIn, request: Request) -> DirectoryListOut:
    with transaction(request.app.state.sessions) as db:
        directories = {directory.id: directory for directory in db.scalars(select(Directory))}
        if sorted(body.ids) != sorted(directories):
            raise AppError("invalid_order", fields={"ids": "invalid_order"})
        for position, identifier in enumerate(body.ids, start=1):
            directories[identifier].position = position
    with request.app.state.sessions() as db:
        return DirectoryListOut(
            items=queries.summaries(db, scanner(request), next_runs(request, db))
        )


@router.get("/directories/{directory_id}/overview", response_model=DirectorySummaryOut)
def overview(directory_id: int, request: Request, db: DB) -> DirectorySummaryOut:
    return summary(request, db, directory_id)


@router.put("/directories/{directory_id}", response_model=DirectorySummaryOut)
def update_directory(directory_id: int, body: DirectoryIn, request: Request) -> DirectorySummaryOut:
    with transaction(request.app.state.sessions) as db:
        directory = queries.get_directory(db, directory_id)
        clean = validated(request, db, body, directory_id)
        for key, value in clean.model_dump().items():
            setattr(directory, key, value)
        directory.updated_at = utcnow()
        db.flush()
        scheduler(request).sync(directory)
    with request.app.state.sessions() as db:
        return summary(request, db, directory_id)


@router.delete("/directories/{directory_id}", status_code=204, response_class=Response)
def delete_directory(directory_id: int, request: Request) -> None:
    with request.app.state.sessions() as db:
        queries.get_directory(db, directory_id)
    scheduler(request).remove(directory_id)
    # Only DiskSprawl's own records go, in batches: the folder and its files are never touched.
    scanner(request).forget(directory_id)


@router.post("/directories/{directory_id}/scan", response_model=ProgressOut, status_code=202)
def scan_now(directory_id: int, request: Request) -> ProgressOut:
    queue = scanner(request)
    scan_id = queue.enqueue(directory_id, "manual")
    with request.app.state.sessions() as db:
        scan = db.get(Scan, scan_id)
        if scan is None:
            raise AppError("scan_not_found", 404)
        return queries.progress_out(scan, queue.live(), queue.queue_positions(db))


@router.get("/directories/{directory_id}/tree", response_model=TreeOut)
def tree(
    directory_id: int,
    db: MapDB,
    scan: int | None = None,
    path: Annotated[str, Query(max_length=65536)] = "",
    folder: Annotated[int | None, Query(ge=1, le=2**53 - 1)] = None,
) -> TreeOut:
    return queries.tree(db, directory_id, scan, path, folder)


@router.post("/directories/{directory_id}/inspect-files", response_model=FileInspectionOut)
async def inspect_files(
    directory_id: int, body: FileInspectionIn, request: Request
) -> FileInspectionOut:
    stopped = threading.Event()

    def target() -> DirectoryOut:
        with request.app.state.sessions() as db:
            return queries.inspection_directory(map_snapshot(db), directory_id, body)

    def read() -> FileInspectionOut:
        directory = target()
        result = inspection.read_files(config(request).scan_root, directory, body.path, stopped)
        # Don't hold a snapshot over NAS I/O or return data for a map that changed meanwhile.
        if target().updated_at != directory.updated_at:
            raise AppError("inspection_stale", 409)
        return result

    async def watch_disconnect() -> None:
        # FastAPI has already consumed the body. Wait for the browser's AbortController.
        while (await request.receive())["type"] != "http.disconnect":
            pass
        stopped.set()

    watcher = asyncio.create_task(watch_disconnect())
    try:
        return await run_in_threadpool(read)
    finally:
        stopped.set()
        watcher.cancel()
        with suppress(asyncio.CancelledError):
            await watcher


@router.get("/directories/{directory_id}/diff", response_model=DiffOut)
def diff(
    directory_id: int,
    db: MapDB,
    from_scan: Annotated[int | None, Query(alias="from")] = None,
    to_scan: Annotated[int | None, Query(alias="to")] = None,
    path: Annotated[str, Query(max_length=65536)] = "",
    folder: Annotated[int | None, Query(ge=1, le=2**53 - 1)] = None,
) -> DiffOut:
    return queries.diff(db, directory_id, from_scan, to_scan, path, folder)


@router.get("/directories/{directory_id}/scans", response_model=ScanListOut)
def directory_scans(
    directory_id: int,
    db: DB,
    days: Annotated[int | None, Query(ge=1, le=3660)] = None,
    limit: Annotated[int, Query(ge=1, le=2000)] = 500,
) -> ScanListOut:
    return ScanListOut(items=queries.scans(db, directory_id, days, limit))


@router.get("/directories/{directory_id}/retained-scans", response_model=RetainedScanListOut)
def retained_scans(directory_id: int, request: Request, db: MapDB) -> RetainedScanListOut:
    queries.get_directory(db, directory_id)
    policy = retention.Policy.from_settings(settings_store.load(db))
    return RetainedScanListOut(items=retention.maps(
        db, directory_id, policy, utcnow().astimezone(config(request).zone),
    ))


@router.get("/directories/{directory_id}/capacity", response_model=CapacityHistoryOut)
def capacity(
    directory_id: int, db: DB, days: Annotated[int, Query(ge=1, le=3660)] = 30
) -> CapacityHistoryOut:
    return queries.capacity_history(db, directory_id, days)


@router.get("/directories/{directory_id}/folder-history", response_model=FolderHistoryOut)
def subfolder_history(
    directory_id: int, path: SubfolderPath, db: MapDB, days: Annotated[int, Query(ge=1, le=365)] = 90,
) -> FolderHistoryOut:
    return folder_history.history(db, directory_id, path, days)


@router.get("/favorites", response_model=FavoriteListOut)
def favorites(db: DB, days: Annotated[int, Query(ge=1, le=365)] = 90) -> FavoriteListOut:
    return FavoriteListOut(items=folder_history.favorites(db, days))


@router.post("/favorites", response_model=FavoriteOut, status_code=201)
def follow_folder(body: FavoriteIn, request: Request) -> FavoriteOut:
    with scanner(request).storage_lock, transaction(request.app.state.sessions) as db:
        return folder_history.follow(db, body)


@router.delete("/favorites/{favorite_id}", status_code=204, response_class=Response)
def unfollow_folder(favorite_id: int, request: Request) -> None:
    with scanner(request).storage_lock:
        retention.unfollow(request.app.state.sessions, favorite_id)


# Scans and the queue


@router.get("/pins", response_model=PinListOut)
def pins(db: DB) -> PinListOut:
    return PinListOut(items=queries.pins(db))


@router.put("/scans/{scan_id}/pin", response_model=ScanOut)
def pin_scan(scan_id: int, body: PinIn, request: Request) -> ScanOut:
    with scanner(request).storage_lock, transaction(request.app.state.sessions) as db:
        scan = retention.pin_target(db, scan_id)
        scan.pin_name = body.name
        return ScanOut.model_validate(scan)


def unpin_change(scan_id: int, request: Request, db: Session) -> tuple[Scan, retention.Change]:
    scan = retention.pin_target(db, scan_id)
    if scan.pin_name is None:
        raise AppError("scan_not_pinned", 409)
    policy = retention.Policy.from_settings(settings_store.load(db))
    now = utcnow().astimezone(config(request).zone)
    return scan, retention.change(db, policy, policy, now, unpin=scan)


@router.get("/scans/{scan_id}/unpin-preview", response_model=RetentionPreviewOut)
def preview_unpin(scan_id: int, request: Request, db: MapDB) -> RetentionPreviewOut:
    _, change = unpin_change(scan_id, request, db)
    return change.preview


@router.delete("/scans/{scan_id}/pin", status_code=204, response_class=Response)
def unpin_scan(scan_id: int, request: Request, confirmation: str | None = None) -> None:
    sessions = request.app.state.sessions
    with scanner(request).storage_lock:
        with transaction(sessions) as db:
            scan, change = unpin_change(scan_id, request, db)
            change.confirm(db, confirmation)
            scan.pin_name = None
        retention.cleanup(sessions, change.expired)


@router.get("/scans/{scan_id}", response_model=ScanOut)
def get_scan(scan_id: int, db: DB) -> ScanOut:
    scan = db.get(Scan, scan_id)
    if scan is None:
        raise AppError("scan_not_found", 404)
    return ScanOut.model_validate(scan)


@router.post("/scans/{scan_id}/cancel", response_model=ScanOut)
def cancel_scan(scan_id: int, request: Request) -> ScanOut:
    scanner(request).cancel(scan_id)
    with request.app.state.sessions() as db:
        scan = db.get(Scan, scan_id)
        if scan is None:
            raise AppError("scan_not_found", 404)
        return ScanOut.model_validate(scan)


@router.get("/scans/{scan_id}/log", response_class=PlainTextResponse)
def scan_log(scan_id: int, request: Request) -> PlainTextResponse:
    # The scan's log file (scan_logs.py) as a download; a running scan's log, as far as it goes.
    with request.app.state.sessions() as db:
        scan = db.get(Scan, scan_id)
        if scan is None:
            raise AppError("scan_not_found", 404)
        relative = scan.log_file
    # Read whole, outside the database session: a log that grows meanwhile is sent as it was.
    content = scanner(request).logs.read(relative) if relative else None
    if relative is None or content is None:
        raise AppError("scan_log_not_found", 404)
    return PlainTextResponse(
        content,
        headers={
            "Content-Disposition": scan_logs.content_disposition(scan_logs.download_name(relative))
        },
    )


@router.get("/queue", response_model=QueueOut)
def queue(request: Request, db: DB) -> QueueOut:
    return QueueOut(items=queries.active_progress(db, scanner(request)))


# Settings


def settings_out(request: Request, values: dict[str, int]) -> SettingsOut:
    return SettingsOut(**values, timezone=config(request).tz)


@router.get("/settings", response_model=SettingsOut)
def get_settings(request: Request, db: DB) -> SettingsOut:
    return settings_out(request, settings_store.load(db))


@router.get("/whats-new", response_model=WhatsNewOut)
def get_whats_new(db: DB) -> WhatsNewOut:
    return WhatsNewOut(seen=settings_store.load_seen_notes(db))


@router.post("/whats-new/seen", response_model=WhatsNewOut)
def post_whats_new_seen(body: WhatsNewSeenIn, request: Request) -> WhatsNewOut:
    with transaction(request.app.state.sessions) as db:
        return WhatsNewOut(seen=settings_store.mark_notes_seen(db, body.ids))


def settings_change(
    body: SettingsIn, request: Request, db: Session,
) -> tuple[dict[str, int], retention.Change]:
    if body.critical_percent <= body.warn_percent:
        raise AppError("thresholds_out_of_order", fields={"critical_percent": "thresholds_out_of_order"})
    before = settings_store.load(db)
    proposed = before | body.model_dump(exclude_unset=True)
    return before, retention.change(
        db, retention.Policy.from_settings(before), retention.Policy.from_settings(proposed),
        utcnow().astimezone(config(request).zone),
    )


@router.post("/settings/preview", response_model=RetentionPreviewOut)
def preview_settings(body: SettingsIn, request: Request, db: MapDB) -> RetentionPreviewOut:
    _, change = settings_change(body, request, db)
    return change.preview


@router.put("/settings", response_model=SettingsOut)
def put_settings(body: SettingsIn, request: Request, confirmation: str | None = None) -> SettingsOut:
    sessions = request.app.state.sessions
    with scanner(request).storage_lock:
        with transaction(sessions) as db:
            before, change = settings_change(body, request, db)
            change.confirm(db, confirmation)
            values = settings_store.save(db, body.model_dump(exclude_unset=True))
        retention.cleanup(sessions, change.expired)
    if values["scan_log_days"] < before["scan_log_days"]:
        scanner(request).sweep_logs(values["scan_log_days"])
    if values["capacity_interval_minutes"] != before["capacity_interval_minutes"]:
        scheduler(request).schedule_capacity(values["capacity_interval_minutes"])
    if any(
        values[key] != before[key]
        for key in ("warn_percent", "critical_percent", "capacity_interval_minutes")
    ):
        notifier(request).wake()
    return settings_out(request, values)


# Folder rules are shared by the installation; receiving their alerts is a device choice.


@router.get("/growth-rules", response_model=GrowthRuleListOut)
def growth_rules(db: DB) -> GrowthRuleListOut:
    return GrowthRuleListOut(items=growth.rules(db))


@router.post("/growth-rules/preview", response_model=GrowthEvaluationOut)
def preview_growth_rule(body: GrowthRuleIn, db: DB) -> GrowthEvaluationOut:
    return growth.latest(db, body.directory_id).evaluate(body)


@router.post("/growth-rules", response_model=GrowthRuleOut, status_code=201)
def create_growth_rule(body: GrowthRuleIn, request: Request) -> GrowthRuleOut:
    with transaction(request.app.state.sessions) as db:
        return growth.save(db, body)


@router.put("/growth-rules/{rule_id}", response_model=GrowthRuleOut)
def update_growth_rule(rule_id: int, body: GrowthRuleIn, request: Request) -> GrowthRuleOut:
    with transaction(request.app.state.sessions) as db:
        return growth.save(db, body, rule_id)


@router.delete("/growth-rules/{rule_id}", status_code=204, response_class=Response)
def delete_growth_rule(rule_id: int, request: Request) -> None:
    with transaction(request.app.state.sessions) as db:
        growth.remove(db, rule_id)


# Notifications (src/disksprawl/notifications.py): each browser registers itself and chooses what
# it is told.


@router.get("/push", response_model=PushConfigOut)
def push_config(request: Request) -> PushConfigOut:
    return PushConfigOut(public_key=notifier(request).public_key)


@router.put("/push/subscription", response_model=PushPreferencesOut)
def push_subscribe(body: PushSubscriptionIn, request: Request) -> PushPreferencesOut:
    # The security middleware already checked that this is the page's origin, and this server's.
    origin = request.headers.get("origin", "")
    session = get_auth(request).session_digest(request.cookies.get(COOKIE))
    with transaction(request.app.state.sessions) as db:
        preferences = notifications.subscribe(db, body, origin, session)
    notifier(request).wake()
    return preferences


@router.patch("/push/subscription", response_model=PushPreferencesOut)
def push_choose(body: PushPreferencesIn, request: Request) -> PushPreferencesOut:
    with transaction(request.app.state.sessions) as db:
        preferences = notifications.choose(db, body)
    notifier(request).wake()
    return preferences


@router.post("/push/unsubscribe", status_code=204, response_class=Response)
def push_unsubscribe(body: PushEndpointIn, request: Request) -> None:
    with transaction(request.app.state.sessions) as db:
        notifications.unsubscribe(db, body.endpoint)
