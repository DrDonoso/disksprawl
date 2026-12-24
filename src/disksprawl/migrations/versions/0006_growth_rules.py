"""Folder alert rules and the devices that opted into them.

Revision ID: 0006
Revises: 0005
"""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "growth_rules",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "directory_id", sa.Integer(), sa.ForeignKey("directories.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("path", sa.String(65536), nullable=False),
        sa.Column("condition", sa.String(10), nullable=False),
        sa.Column("amount", sa.BigInteger(), nullable=False),
        sa.Column("unit", sa.String(4), nullable=False),
        sa.Column("period", sa.String(10), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("last_scan_id", sa.Integer(), nullable=False),
        sa.Column("breached", sa.Boolean(), nullable=False),
    )
    op.create_index("ix_growth_rules_directory_id", "growth_rules", ["directory_id"])
    op.add_column(
        "push_subscriptions",
        sa.Column("notify_growth_alerts", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.execute("DELETE FROM push_messages WHERE kind = 'growth'")
    with op.batch_alter_table("push_subscriptions") as batch:
        batch.drop_column("notify_growth_alerts")
    op.drop_table("growth_rules")
