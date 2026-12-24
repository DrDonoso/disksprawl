"""Volume identity and the advance notices each browser opted into.

Revision ID: 0005
Revises: 0004
"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("capacity_samples", sa.Column("filesystem_id", sa.String(40), nullable=True))
    op.add_column(
        "push_subscriptions",
        sa.Column("forecast_lead_days", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "push_subscriptions",
        sa.Column("forecast_windows", sa.JSON(), server_default="{}", nullable=False),
    )


def downgrade() -> None:
    op.execute("DELETE FROM push_messages WHERE kind = 'forecast'")
    with op.batch_alter_table("push_subscriptions") as batch:
        batch.drop_column("forecast_windows")
        batch.drop_column("forecast_lead_days")
    with op.batch_alter_table("capacity_samples") as batch:
        batch.drop_column("filesystem_id")
