"""computers with a launcher, and the agents that it opens

Revision ID: 0020
Revises: 0019
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STATUS = "'pending', 'active', 'rejected', 'expired', 'revoked'"
_STATES = "'proposed', 'asked', 'sent', 'unsure', 'open', 'closing', 'closed', 'failed', 'taken_back', 'handed'"


def _time(name: str, *, nullable: bool = True, **more: object) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable, **more)  # type: ignore[arg-type]


def upgrade() -> None:
    # The references below take them one by one. In the order of app/db.py, as the release that still serves takes them, too.
    op.execute("LOCK TABLE groups, agents, invite_requests, agent_invites, users IN SHARE ROW EXCLUSIVE MODE")
    op.create_table(
        "launchers",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("key_hash", sa.LargeBinary(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("computer", sa.Text(), nullable=False),
        sa.Column("system", sa.Text(), nullable=False),
        sa.Column("system_version", sa.Text(), nullable=True),
        sa.Column("version", sa.Text(), nullable=False),
        sa.Column("code", sa.Text(), nullable=True),
        _time("expires_at"),
        sa.Column("source_ip", sa.Text(), nullable=True),
        _time("decided_at"),
        _time("revoked_at"),
        sa.Column("close_all", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("told", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'{}'"), nullable=False),
        _time("last_call_at"),
        sa.Column("shown_online", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        _time("created_at", nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(f"status IN ({_STATUS})", name=op.f("ck_launchers_status")),
        sa.CheckConstraint(
            "status <> 'pending' OR (code IS NOT NULL AND expires_at IS NOT NULL)", name=op.f("ck_launchers_pending_has_code")
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_launchers_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_launchers")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_launchers_key_hash")),
    )
    op.create_index("ix_launchers_user_id", "launchers", ["user_id"])
    op.create_index(
        "uq_launchers_pending_code", "launchers", ["code"], unique=True, postgresql_where=sa.text("status = 'pending'")
    )
    op.create_table(
        "launcher_agents",
        sa.Column("launcher_id", sa.Uuid(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        _time("since"),
        sa.Column("folder", sa.Text(), nullable=True),
        sa.Column("folder_ref", sa.Text(), nullable=True),
        sa.Column("waits_for", sa.Text(), nullable=True),
        _time("told_at", nullable=False),
        sa.Column("wait_seq", sa.BigInteger(), nullable=False),
        sa.Column("missed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        _time("back_at"),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_launcher_agents_agent_id")),
        sa.ForeignKeyConstraint(
            ["launcher_id"], ["launchers.id"], name=op.f("fk_launcher_agents_launcher_id"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("launcher_id", "agent_id", name=op.f("pk_launcher_agents")),
    )
    op.create_index("ix_launcher_agents_agent_id", "launcher_agents", ["agent_id"])
    op.create_table(
        "agent_calls",
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("call", sa.Text(), nullable=False),
        _time("called_at", nullable=False),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_agent_calls_agent_id")),
        sa.PrimaryKeyConstraint("agent_id", name=op.f("pk_agent_calls")),
    )
    op.create_table(
        "launch_runs",
        sa.Column("public_id", sa.Text(), nullable=False),
        sa.Column("launcher_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.Text(), nullable=True),
        sa.Column("cli", sa.Text(), nullable=True),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("folder", sa.Text(), nullable=True),
        sa.Column("folder_ref", sa.Text(), nullable=True),
        sa.Column("beside_id", sa.Uuid(), nullable=True),
        sa.Column("remote_control", sa.Boolean(), nullable=True),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("effort", sa.Text(), nullable=True),
        sa.Column("said", sa.Text(), nullable=True),
        sa.Column("request_id", sa.Uuid(), nullable=True),
        sa.Column("invite_id", sa.Uuid(), nullable=True),
        sa.Column("tag", sa.Text(), nullable=True),
        sa.Column("connect_epoch", sa.Integer(), nullable=True),
        sa.Column("press", sa.Uuid(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("waits_for", sa.Text(), nullable=True),
        _time("asked_at", nullable=False, server_default=sa.text("now()")),
        _time("sent_at"),
        _time("given_at"),
        _time("heard_at"),
        _time("opened_at"),
        _time("ended_at"),
        _time("told_at"),
        sa.Column("wait_seq", sa.BigInteger(), nullable=True),
        _time("back_at"),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.CheckConstraint("kind IN ('resume', 'start')", name=op.f("ck_launch_runs_kind")),
        sa.CheckConstraint(f"state IN ({_STATES})", name=op.f("ck_launch_runs_state")),
        sa.CheckConstraint("kind = 'start' OR agent_id IS NOT NULL", name=op.f("ck_launch_runs_resume_has_agent")),
        sa.CheckConstraint(
            "kind = 'resume' OR (name IS NOT NULL AND cli IS NOT NULL AND group_id IS NOT NULL)",
            name=op.f("ck_launch_runs_start_has_name"),
        ),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_launch_runs_agent_id")),
        sa.ForeignKeyConstraint(["beside_id"], ["agents.id"], name=op.f("fk_launch_runs_beside_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_launch_runs_group_id")),
        sa.ForeignKeyConstraint(["invite_id"], ["agent_invites.id"], name=op.f("fk_launch_runs_invite_id")),
        sa.ForeignKeyConstraint(["launcher_id"], ["launchers.id"], name=op.f("fk_launch_runs_launcher_id")),
        sa.ForeignKeyConstraint(["request_id"], ["invite_requests.id"], name=op.f("fk_launch_runs_request_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_launch_runs_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_launch_runs")),
        sa.UniqueConstraint("invite_id", name=op.f("uq_launch_runs_invite_id")),
        sa.UniqueConstraint("public_id", name=op.f("uq_launch_runs_public_id")),
        sa.UniqueConstraint("tag", name=op.f("uq_launch_runs_tag")),
    )
    op.create_index("ix_launch_runs_agent_id", "launch_runs", ["agent_id"])
    op.create_index("ix_launch_runs_launcher_id_state", "launch_runs", ["launcher_id", "state"])
    op.create_index("ix_launch_runs_request_id", "launch_runs", ["request_id"])
    op.create_index(
        "uq_launch_runs_opening",
        "launch_runs",
        ["agent_id"],
        unique=True,
        postgresql_where=sa.text("kind = 'resume' AND state IN ('asked', 'sent', 'unsure')"),
    )


def downgrade() -> None:
    # The release before would give the agent that asked an invitation that a launcher may have used,
    # and it knows no request for closed agents.
    op.execute(
        "UPDATE invite_requests SET status = 'withdrawn', decided_at = now() WHERE status IN ('pending', 'approved')"
        " AND id IN (SELECT request_id FROM launch_runs WHERE request_id IS NOT NULL)"
    )
    for table in ("launch_runs", "agent_calls", "launcher_agents", "launchers"):
        op.drop_table(table)
