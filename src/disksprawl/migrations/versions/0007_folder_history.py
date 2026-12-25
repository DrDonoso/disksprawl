"""Followed folders and their measurements.

Revision ID: 0007
Revises: 0006
"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "favorites",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "directory_id", sa.Integer(), sa.ForeignKey("directories.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("path", sa.String(65536), nullable=False),
        sa.UniqueConstraint("directory_id", "path", name="uq_favorites_directory_path"),
        sqlite_autoincrement=True,
    )
    op.create_table(
        "folder_measurements",
        sa.Column(
            "favorite_id", sa.Integer(), sa.ForeignKey("favorites.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "scan_id", sa.Integer(), sa.ForeignKey("scans.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("size", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_folder_measurements_scan", "folder_measurements", ["scan_id"])


def downgrade() -> None:
    op.drop_table("folder_measurements")
    op.drop_table("favorites")
