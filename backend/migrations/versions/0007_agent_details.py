"""where an agent runs: its session id, sealed, and the name of its computer

Revision ID: 0007
Revises: 0006
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # No row is written: of an id the database has the hash only, so each agent's own next call brings it.
    op.add_column("agents", sa.Column("session_sealed", sa.LargeBinary(), nullable=True))
    op.add_column("agents", sa.Column("host_name", sa.Text(), nullable=True))
    op.create_check_constraint(op.f("ck_agents_sealed_with_hash"), "agents", "session_sealed IS NULL OR session_hash IS NOT NULL")
    op.create_check_constraint(op.f("ck_agents_host_name"), "agents", "length(host_name) <= 100")


def downgrade() -> None:
    op.drop_constraint(op.f("ck_agents_host_name"), "agents", type_="check")
    op.drop_constraint(op.f("ck_agents_sealed_with_hash"), "agents", type_="check")
    op.drop_column("agents", "host_name")
    op.drop_column("agents", "session_sealed")
