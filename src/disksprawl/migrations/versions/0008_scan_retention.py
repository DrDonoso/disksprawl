"""Named reference scans and optional calendar retention.

Revision ID: 0008
Revises: 0007
"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("scans", sa.Column("pin_name", sa.String(60), nullable=True))


def downgrade() -> None:
    op.execute("DELETE FROM settings WHERE key IN ('keep_weeks', 'keep_months')")
    with op.batch_alter_table("scans") as batch:
        batch.drop_column("pin_name")
