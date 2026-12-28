"""agent alias

Revision ID: 0002
Revises: 0001
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for table in ("agents", "memberships"):
        op.add_column(table, sa.Column("own_name", sa.Text(), nullable=True))
    # A constant default: no row is written, and the version before this one need not name the column.
    past = sa.Column("past_aliases", sa.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False)
    op.add_column("agents", past)


def downgrade() -> None:
    op.drop_column("agents", "past_aliases")
    for table in ("agents", "memberships"):
        # Without aliases each is called what it calls itself, which was kept free for it.
        op.execute(f"UPDATE {table} SET name = own_name WHERE own_name IS NOT NULL")
        op.drop_column(table, "own_name")
