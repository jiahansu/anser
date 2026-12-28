"""public agents: an attribute of any agent, no longer the same as running without a session

Revision ID: 0004
Revises: 0003
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for table in ("agents", "memberships"):
        op.add_column(table, sa.Column("public", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.drop_constraint(op.f("ck_agents_owner"), "agents", type_="check")
    # Every agent without a session was public and had no user: now it belongs to the administrator who made it, as the log
    # says, or to the first one there is. Keys, groups and names stay.
    op.execute(
        """
        UPDATE agents SET public = true, approved_at = created_at, user_id = coalesce(
            (SELECT users.id FROM op_logs JOIN users ON users.id = actor_user_id AND users.status = 'active'
             WHERE action = 'standing_created' AND agent_id = agents.id ORDER BY op_logs.id LIMIT 1),
            (SELECT id FROM users ORDER BY status = 'active' DESC, is_admin DESC, id LIMIT 1)
        ) WHERE kind = 'standing'
        """
    )
    op.alter_column("agents", "user_id", existing_type=sa.Uuid(), nullable=False)


def downgrade() -> None:
    op.alter_column("agents", "user_id", existing_type=sa.Uuid(), nullable=True)
    # Version 0002 knows a public session as nothing but an agent of its user; what others wrote to it stays in the records.
    op.execute("UPDATE agents SET user_id = NULL, approved_at = NULL WHERE kind = 'standing'")
    op.create_check_constraint(op.f("ck_agents_owner"), "agents", "(kind = 'session') = (user_id IS NOT NULL)")
    for table in ("agents", "memberships"):
        op.drop_column(table, "public")
