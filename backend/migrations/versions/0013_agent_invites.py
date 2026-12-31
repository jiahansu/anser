"""agents that an agent brings in: the request to its user, and one invitation per new agent

And a default for the count of unattended groups, which no release uses any more: the next one takes the column away while this
one still serves, so this one must not name it in any statement.

Revision ID: 0013
Revises: 0012
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OPEN = sa.text("status IN ('pending', 'approved')")


def upgrade() -> None:
    op.create_table(
        "invite_requests",
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("membership_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("connect_epoch", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'done', 'rejected', 'expired', 'withdrawn')",
            name=op.f("ck_invite_requests_status"),
        ),
        sa.CheckConstraint(
            "status <> 'approved' OR connect_epoch IS NOT NULL", name=op.f("ck_invite_requests_approved_has_epoch")
        ),
        sa.ForeignKeyConstraint(["membership_id"], ["memberships.id"], name=op.f("fk_invite_requests_membership_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_invite_requests_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invite_requests")),
    )
    op.create_index(op.f("ix_invite_requests_membership_id"), "invite_requests", ["membership_id"])
    op.create_index("uq_invite_requests_open", "invite_requests", ["membership_id"], unique=True, postgresql_where=_OPEN)
    op.create_index("ix_invite_requests_open_user", "invite_requests", ["user_id"], postgresql_where=_OPEN)
    op.create_table(
        "agent_invites",
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("tag", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=True),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("(agent_id IS NULL) = (used_at IS NULL)", name=op.f("ck_agent_invites_used")),
        sa.ForeignKeyConstraint(["request_id"], ["invite_requests.id"], name=op.f("fk_agent_invites_request_id")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_agent_invites_agent_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_invites")),
        sa.UniqueConstraint("tag", name=op.f("uq_agent_invites_tag")),
        sa.UniqueConstraint("agent_id", name=op.f("uq_agent_invites_agent_id")),
    )
    op.create_index(op.f("ix_agent_invites_request_id"), "agent_invites", ["request_id"])
    op.alter_column("groups", "unattended_count", server_default=sa.text("0"))


def downgrade() -> None:
    op.alter_column("groups", "unattended_count", server_default=None)
    op.drop_table("agent_invites")
    op.drop_table("invite_requests")
