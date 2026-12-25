import sqlite3
from pathlib import Path

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from conftest import WRITE, new_directory, record
from fastapi.testclient import TestClient

from disksprawl.app import create_app
from disksprawl.config import Settings
from disksprawl.db import Base, create_db_engine, migrate


def test_the_migrations_create_exactly_the_models(tmp_path: Path) -> None:
    path = tmp_path / "disksprawl.db"
    migrate(path)
    engine = create_db_engine(path)
    try:
        with engine.connect() as connection:
            differences = compare_metadata(MigrationContext.configure(connection), Base.metadata)
    finally:
        engine.dispose()
    assert differences == []


def migration_config(path: Path) -> Config:
    config = Config()
    config.set_main_option("script_location", "disksprawl:migrations")
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    config.attributes["configure_logger"] = False
    return config


def test_retention_downgrade_preserves_scans_and_favorites(settings: Settings, tmp_path: Path) -> None:
    with TestClient(create_app(settings)) as client:
        directory = new_directory(client, "Media")
        scan = record(client, directory, {"": 300, "Movies": 200}, tmp_path)
        assert client.post("/api/favorites", headers=WRITE,
                           json={"directory_id": directory, "path": "Movies"}).status_code == 201
        with sqlite3.connect(settings.database_path) as db:
            db.execute("UPDATE scans SET pin_name = 'Reference' WHERE id = ?", (scan,))
            db.executemany("INSERT INTO settings (key, value) VALUES (?, ?)",
                           [("keep_scans", 5), ("keep_weeks", 13), ("keep_months", 12)])

    command.downgrade(migration_config(settings.database_path), "0007")
    with sqlite3.connect(settings.database_path) as db:
        assert "pin_name" not in {row[1] for row in db.execute("PRAGMA table_info(scans)")}
        assert db.execute("SELECT key FROM settings WHERE key LIKE 'keep_%'").fetchall() == [
            ("keep_scans",)
        ]
        assert not db.execute("PRAGMA foreign_key_check").fetchall()

    with TestClient(create_app(settings)) as client:
        current = client.get("/api/settings").json()
        assert (current["keep_scans"], current["keep_weeks"], current["keep_months"]) == (5, 0, 0)
        tree = client.get(f"/api/directories/{directory}/tree", params={"scan": scan}).json()
        assert tree["scan"]["pin_name"] is None and tree["size"] == 300
        assert client.get("/api/favorites").json()["items"][0]["latest"]["size"] == 200


def test_downgrading_favorites_keeps_the_original_scan(settings: Settings, tmp_path: Path) -> None:
    with TestClient(create_app(settings)) as client:
        media = new_directory(client, "Media")
        scan = record(client, media, {"": 300, "Movies": 200}, tmp_path)
        response = client.post("/api/favorites", headers=WRITE,
                               json={"directory_id": media, "path": "Movies"})
        assert response.status_code == 201
    command.downgrade(migration_config(settings.database_path), "0006")
    with sqlite3.connect(settings.database_path) as db:
        assert not db.execute("PRAGMA table_info(favorites)").fetchall()
        assert not db.execute("PRAGMA table_info(folder_measurements)").fetchall()
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/favorites").json() == {"items": []}
        tree = client.get(f"/api/directories/{media}/tree", params={"scan": scan, "path": "Movies"})
        assert tree.json()["size"] == 200


def test_the_scan_logs_migration_goes_back(tmp_path: Path) -> None:
    path = tmp_path / "disksprawl.db"
    config = migration_config(path)

    def columns() -> set[str]:
        with sqlite3.connect(path) as connection:
            return {row[1] for row in connection.execute("PRAGMA table_info(scans)")}

    command.upgrade(config, "head")
    assert "log_file" in columns()
    command.downgrade(config, "0003")
    assert "log_file" not in columns() and "notified" in columns()
    command.upgrade(config, "head")
    assert "log_file" in columns()


def test_alerts_are_opt_in_and_downgrade_keeps_other_messages(tmp_path: Path) -> None:
    path = tmp_path / "disksprawl.db"
    config = migration_config(path)
    command.upgrade(config, "0004")
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO push_subscriptions (endpoint, p256dh, auth, origin, locale, "
            "notify_manual_scans, notify_scheduled_scans, notify_failed_scans, notify_capacity, "
            "capacity_levels, failures, created_at, updated_at) "
            "VALUES ('example', '', '', '', 'es', 1, 0, 1, 0, '{}', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        )
        db.execute(
            "INSERT INTO push_messages (subscription_id, kind, created_at) "
            "VALUES (1, 'capacity', CURRENT_TIMESTAMP)"
        )
    command.upgrade(config, "head")
    with sqlite3.connect(path) as db:
        assert db.execute(
            "SELECT notify_capacity, forecast_lead_days, forecast_windows, notify_growth_alerts "
            "FROM push_subscriptions"
        ).fetchone() == (0, 0, "{}", 0)
        db.execute(
            "INSERT INTO push_messages (subscription_id, kind, created_at) "
            "VALUES (1, 'forecast', CURRENT_TIMESTAMP), (1, 'growth', CURRENT_TIMESTAMP)"
        )
    command.downgrade(config, "0005")
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT kind FROM push_messages ORDER BY id").fetchall() == [
            ("capacity",), ("forecast",),
        ]
        assert not db.execute("PRAGMA table_info(growth_rules)").fetchall()
    command.downgrade(config, "0004")
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT kind FROM push_messages").fetchall() == [("capacity",)]
        assert db.execute("SELECT locale, notify_capacity FROM push_subscriptions").fetchone() == ("es", 0)
        assert "filesystem_id" not in {r[1] for r in db.execute("PRAGMA table_info(capacity_samples)")}
