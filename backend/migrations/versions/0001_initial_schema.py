"""initial schema

Revision ID: 0001
Revises:
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # For ILIKE search in messages of any language; needs the database locale C.UTF-8, see docker-compose.yml.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_table(
        "ops_status",
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("detail", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'{}'"), nullable=False),
        sa.PrimaryKeyConstraint("name", name=op.f("pk_ops_status")),
    )
    op.create_table(
        "rate_events",
        sa.Column("bucket", sa.Text(), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_rate_events")),
    )
    op.create_index("ix_rate_events_bucket_created_at", "rate_events", ["bucket", "created_at"], unique=False)
    op.create_table(
        "users",
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("is_admin", sa.Boolean(), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by_id", sa.Uuid(), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("connect_tag", sa.Text(), nullable=False),
        sa.Column("connect_epoch", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("connect_from", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("status IN ('pending', 'active', 'rejected', 'disabled')", name=op.f("ck_users_status")),
        sa.CheckConstraint("email = lower(email)", name=op.f("ck_users_email_lower")),
        sa.ForeignKeyConstraint(["decided_by_id"], ["users.id"], name=op.f("fk_users_decided_by_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        sa.UniqueConstraint("connect_tag", name=op.f("uq_users_connect_tag")),
        sa.UniqueConstraint("email", name=op.f("uq_users_email")),
    )
    op.create_table(
        "agents",
        sa.Column("public_id", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("brand", sa.Text(), nullable=False),
        sa.Column("client_version", sa.Text(), nullable=True),
        sa.Column("key_epoch", sa.Integer(), nullable=False),
        sa.Column("key_issued", sa.Integer(), nullable=False),
        sa.Column("session_hash", sa.LargeBinary(), nullable=True),
        sa.Column("key_file", sa.Text(), nullable=True),
        sa.Column("inbox_seq", sa.BigInteger(), nullable=False),
        sa.Column("wait_seq", sa.BigInteger(), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("listen_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("shown_presence", sa.Text(), server_default="offline", nullable=False),
        sa.Column("idle_since", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("allowed_sources", sa.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False),
        sa.Column("last_source", sa.Text(), nullable=True),
        sa.Column("last_source_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("(kind = 'session') = (user_id IS NOT NULL)", name=op.f("ck_agents_owner")),
        sa.CheckConstraint("kind = 'session' OR session_hash IS NULL", name=op.f("ck_agents_standing_without_session")),
        sa.CheckConstraint("kind IN ('session', 'standing')", name=op.f("ck_agents_kind")),
        sa.CheckConstraint("shown_presence IN ('listening', 'idle', 'offline')", name=op.f("ck_agents_shown_presence")),
        sa.CheckConstraint("key_issued >= key_epoch", name=op.f("ck_agents_issued")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_agents_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agents")),
        sa.UniqueConstraint("public_id", name=op.f("uq_agents_public_id")),
    )
    op.create_index(
        "ix_agents_shown", "agents", ["last_seen_at"], unique=False, postgresql_where=sa.text("shown_presence <> 'offline'")
    )
    op.create_index(op.f("ix_agents_user_id"), "agents", ["user_id"], unique=False)
    op.create_index(
        "uq_agents_session_hash", "agents", ["session_hash"], unique=True, postgresql_where=sa.text("session_hash IS NOT NULL")
    )
    op.create_index(
        "uq_agents_standing_name",
        "agents",
        [sa.literal_column("lower(name)")],
        unique=True,
        postgresql_where=sa.text("kind = 'standing'"),
    )
    op.create_table(
        "user_identities",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("tid", sa.Text(), nullable=False),
        sa.Column("oid", sa.Text(), nullable=False),
        sa.Column("email", sa.Text(), nullable=True),
        sa.Column("upn", sa.Text(), nullable=True),
        sa.Column("guest", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_user_identities_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_identities")),
        sa.UniqueConstraint("tid", "oid", name=op.f("uq_user_identities_tid_oid")),
        sa.UniqueConstraint("user_id", name=op.f("uq_user_identities_user_id")),
    )
    op.create_index("ix_user_identities_email", "user_identities", ["email"], unique=False)
    op.create_index("ix_user_identities_upn", "user_identities", ["upn"], unique=False)
    op.create_table(
        "approved_domains",
        sa.Column("domain", sa.Text(), nullable=False),
        sa.Column("added_by_id", sa.Uuid(), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("domain = lower(domain)", name=op.f("ck_approved_domains_domain_lower")),
        sa.ForeignKeyConstraint(["added_by_id"], ["users.id"], name=op.f("fk_approved_domains_added_by_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_approved_domains")),
        sa.UniqueConstraint("domain", name=op.f("uq_approved_domains_domain")),
    )
    op.create_table(
        "web_sessions",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_web_sessions_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_web_sessions")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_web_sessions_token_hash")),
    )
    op.create_index(op.f("ix_web_sessions_expires_at"), "web_sessions", ["expires_at"], unique=False)
    op.create_index(op.f("ix_web_sessions_user_id"), "web_sessions", ["user_id"], unique=False)
    op.create_table(
        "groups",
        sa.Column("public_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("created_by_agent_id", sa.Uuid(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pause_reason", sa.Text(), nullable=True),
        sa.Column("paused_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("counted_since", sa.DateTime(timezone=True), nullable=True),
        sa.Column("unattended_count", sa.Integer(), nullable=False),
        sa.Column("unattended_dismissed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lead_agent_id", sa.Uuid(), nullable=True),
        sa.Column("lead_set_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lead_lost_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("pause_reason IN ('user', 'limit')", name=op.f("ck_groups_pause_reason")),
        sa.CheckConstraint("(paused_at IS NULL) = (pause_reason IS NULL)", name=op.f("ck_groups_paused")),
        sa.ForeignKeyConstraint(["created_by_agent_id"], ["agents.id"], name=op.f("fk_groups_created_by_agent_id")),
        sa.ForeignKeyConstraint(["created_by_user_id"], ["users.id"], name=op.f("fk_groups_created_by_user_id")),
        sa.ForeignKeyConstraint(["lead_agent_id"], ["agents.id"], name=op.f("fk_groups_lead_agent_id")),
        sa.ForeignKeyConstraint(["paused_by_user_id"], ["users.id"], name=op.f("fk_groups_paused_by_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_groups")),
        sa.UniqueConstraint("public_id", name=op.f("uq_groups_public_id")),
    )
    op.create_index(op.f("ix_groups_lead_agent_id"), "groups", ["lead_agent_id"], unique=False)
    op.create_index(
        "ix_groups_live_name",
        "groups",
        [sa.literal_column("lower(name)")],
        unique=False,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.create_table(
        "key_links",
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("key_epoch", sa.Integer(), nullable=False),
        sa.Column("file", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_key_links_agent_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_key_links")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_key_links_token_hash")),
    )
    op.create_index(op.f("ix_key_links_agent_id"), "key_links", ["agent_id"], unique=False)
    op.create_index("ix_key_links_expires_at", "key_links", ["expires_at"], unique=False)
    op.create_table(
        "wait_tasks",
        sa.Column("task_hash", sa.LargeBinary(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("key_epoch", sa.Integer(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("inbox_nos", sa.ARRAY(sa.BigInteger()), nullable=True),
        sa.Column("more", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("emptied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("polled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("status IN ('working', 'completed', 'cancelled')", name=op.f("ck_wait_tasks_status")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_wait_tasks_agent_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_wait_tasks")),
        sa.UniqueConstraint("task_hash", name=op.f("uq_wait_tasks_task_hash")),
    )
    op.create_index("ix_wait_tasks_expires_at", "wait_tasks", ["expires_at"], unique=False)
    op.create_index(
        "uq_wait_tasks_open", "wait_tasks", ["agent_id", "key_epoch"], unique=True, postgresql_where=sa.text("status = 'working'")
    )
    op.create_table(
        "files",
        sa.Column("public_id", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("to_ref", sa.Text(), nullable=False),
        sa.Column("note", sa.Text(), server_default="", nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=True),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("stored_as", sa.Text(), nullable=False),
        sa.Column("ttl_hours", sa.Integer(), nullable=False),
        sa.Column("upload_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("(state = 'pending') = (expires_at IS NULL)", name=op.f("ck_files_ready_has_end")),
        sa.CheckConstraint("state IN ('pending', 'ready', 'expired', 'deleted')", name=op.f("ck_files_state")),
        sa.CheckConstraint("size > 0", name=op.f("ck_files_size")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_files_agent_id")),
        sa.ForeignKeyConstraint(["ended_by_user_id"], ["users.id"], name=op.f("fk_files_ended_by_user_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_files_group_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_files")),
        sa.UniqueConstraint("public_id", name=op.f("uq_files_public_id")),
        sa.UniqueConstraint("stored_as", name=op.f("uq_files_stored_as")),
    )
    op.create_index(
        "ix_files_alive", "files", ["agent_id"], unique=False, postgresql_where=sa.text("state IN ('pending', 'ready')")
    )
    op.create_index("ix_files_expires_at", "files", ["expires_at"], unique=False, postgresql_where=sa.text("state = 'ready'"))
    op.create_table(
        "memberships",
        sa.Column("kind", sa.Text(), server_default="join", nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("new_group_name", sa.Text(), nullable=True),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("code", sa.Text(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("source_ip", sa.Text(), nullable=True),
        sa.Column("key_epoch", sa.Integer(), nullable=True),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("(kind = 'recognise') = (key_epoch IS NOT NULL)", name=op.f("ck_memberships_recognise_has_epoch")),
        sa.CheckConstraint(
            "group_id IS NOT NULL OR new_group_name IS NOT NULL OR kind = 'recognise'", name=op.f("ck_memberships_target")
        ),
        sa.CheckConstraint("group_id IS NOT NULL OR status <> 'active'", name=op.f("ck_memberships_active_has_group")),
        sa.CheckConstraint("kind IN ('join', 'create', 'recognise')", name=op.f("ck_memberships_kind")),
        sa.CheckConstraint(
            "status <> 'pending' OR (code IS NOT NULL AND expires_at IS NOT NULL)", name=op.f("ck_memberships_pending_has_code")
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'active', 'rejected', 'expired', 'left', 'kicked', 'lapsed')",
            name=op.f("ck_memberships_status"),
        ),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_memberships_agent_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_memberships_group_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_memberships_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_memberships")),
    )
    op.create_index("ix_memberships_agent_id", "memberships", ["agent_id"], unique=False)
    op.create_index(
        "ix_memberships_pending_user", "memberships", ["user_id"], unique=False, postgresql_where=sa.text("status = 'pending'")
    )
    op.create_index(
        "uq_memberships_open",
        "memberships",
        ["group_id", "agent_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'active')"),
    )
    op.create_index(
        "uq_memberships_open_name",
        "memberships",
        ["group_id", sa.literal_column("lower(name)")],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'active')"),
    )
    op.create_index(
        "uq_memberships_pending_code", "memberships", ["code"], unique=True, postgresql_where=sa.text("status = 'pending'")
    )
    op.create_index(
        "uq_memberships_recognise",
        "memberships",
        ["agent_id"],
        unique=True,
        postgresql_where=sa.text("kind = 'recognise' AND status = 'pending'"),
    )
    op.create_table(
        "op_logs",
        sa.Column("actor_type", sa.Text(), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("actor_agent_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("agent_id", sa.Uuid(), nullable=True),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("detail", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("actor_type IN ('user', 'agent', 'system')", name=op.f("ck_op_logs_actor_type")),
        sa.ForeignKeyConstraint(["actor_agent_id"], ["agents.id"], name=op.f("fk_op_logs_actor_agent_id")),
        sa.ForeignKeyConstraint(["actor_user_id"], ["users.id"], name=op.f("fk_op_logs_actor_user_id")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_op_logs_agent_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_op_logs_group_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_op_logs_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_op_logs")),
    )
    op.create_index("ix_op_logs_action_id", "op_logs", ["action", "id"], unique=False)
    op.create_index("ix_op_logs_agent_id_id", "op_logs", ["agent_id", "id"], unique=False)
    op.create_index("ix_op_logs_group_id_id", "op_logs", ["group_id", "id"], unique=False)
    op.create_index("ix_op_logs_user_id_id", "op_logs", ["user_id", "id"], unique=False)
    op.create_table(
        "questions",
        sa.Column("public_id", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("options", sa.ARRAY(sa.Text()), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("form", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
        sa.Column("answers", postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), nullable=True),
        sa.Column("answered_via", sa.Text(), nullable=True),
        sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint(
            "(answers IS NOT NULL) = (form IS NOT NULL AND status = 'answered')", name=op.f("ck_questions_form_answers")
        ),
        sa.CheckConstraint("answered_via IN ('web', 'cli')", name=op.f("ck_questions_answered_via")),
        sa.CheckConstraint("status IN ('open', 'answered', 'withdrawn', 'closed', 'expired')", name=op.f("ck_questions_status")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_questions_agent_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_questions_group_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_questions_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_questions")),
        sa.UniqueConstraint("public_id", name=op.f("uq_questions_public_id")),
    )
    op.create_index(
        "ix_questions_open_agent", "questions", ["agent_id"], unique=False, postgresql_where=sa.text("status = 'open'")
    )
    op.create_index("ix_questions_user_id_id", "questions", ["user_id", "id"], unique=False)
    op.create_table(
        "user_reads",
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("agent_id", sa.Uuid(), nullable=True),
        sa.Column("last_read_id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("(group_id IS NULL) <> (agent_id IS NULL)", name=op.f("ck_user_reads_place")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_user_reads_agent_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_user_reads_group_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_user_reads_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_reads")),
        sa.UniqueConstraint(
            "user_id",
            "group_id",
            "agent_id",
            name=op.f("uq_user_reads_user_id_group_id_agent_id"),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_table(
        "file_links",
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("file_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("key_epoch", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("kind IN ('upload', 'download')", name=op.f("ck_file_links_kind")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_file_links_agent_id")),
        sa.ForeignKeyConstraint(["file_id"], ["files.id"], name=op.f("fk_file_links_file_id"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_file_links")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_file_links_token_hash")),
    )
    op.create_index("ix_file_links_expires_at", "file_links", ["expires_at"], unique=False)
    op.create_index(op.f("ix_file_links_file_id"), "file_links", ["file_id"], unique=False)
    op.create_table(
        "messages",
        sa.Column("group_id", sa.Uuid(), nullable=True),
        sa.Column("chat_agent_id", sa.Uuid(), nullable=True),
        sa.Column("chat_user_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("audience", sa.Text(), nullable=False),
        sa.Column("sender_type", sa.Text(), nullable=False),
        sa.Column("sender_agent_id", sa.Uuid(), nullable=True),
        sa.Column("sender_user_id", sa.Uuid(), nullable=True),
        sa.Column("sender_name", sa.Text(), nullable=False),
        sa.Column("sender_email", sa.Text(), nullable=True),
        sa.Column("to_agent_id", sa.Uuid(), nullable=True),
        sa.Column("to_user_id", sa.Uuid(), nullable=True),
        sa.Column("to_name", sa.Text(), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("event", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("question_id", sa.Uuid(), nullable=True),
        sa.Column("file_id", sa.Uuid(), nullable=True),
        sa.Column("client_msg_id", sa.Text(), nullable=True),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("(kind = 'file') = (file_id IS NOT NULL)", name=op.f("ck_messages_file_has_row")),
        sa.CheckConstraint(
            "(sender_type = 'user') = (sender_user_id IS NOT NULL) AND (sender_type = 'user') = (sender_email IS NOT NULL)",
            name=op.f("ck_messages_user_is_named"),
        ),
        sa.CheckConstraint("audience IN ('group', 'direct')", name=op.f("ck_messages_audience")),
        sa.CheckConstraint(
            "kind IN ('message', 'progress', 'question', 'answer', 'file', 'system')", name=op.f("ck_messages_kind")
        ),
        sa.CheckConstraint("sender_type IN ('user', 'agent', 'system')", name=op.f("ck_messages_sender_type")),
        sa.CheckConstraint(
            "(group_id IS NULL) = (chat_agent_id IS NOT NULL) AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)",
            name=op.f("ck_messages_place"),
        ),
        sa.ForeignKeyConstraint(["chat_agent_id"], ["agents.id"], name=op.f("fk_messages_chat_agent_id")),
        sa.ForeignKeyConstraint(["chat_user_id"], ["users.id"], name=op.f("fk_messages_chat_user_id")),
        sa.ForeignKeyConstraint(["file_id"], ["files.id"], name=op.f("fk_messages_file_id")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_messages_group_id")),
        sa.ForeignKeyConstraint(["question_id"], ["questions.id"], name=op.f("fk_messages_question_id")),
        sa.ForeignKeyConstraint(["sender_agent_id"], ["agents.id"], name=op.f("fk_messages_sender_agent_id")),
        sa.ForeignKeyConstraint(["sender_user_id"], ["users.id"], name=op.f("fk_messages_sender_user_id")),
        sa.ForeignKeyConstraint(["to_agent_id"], ["agents.id"], name=op.f("fk_messages_to_agent_id")),
        sa.ForeignKeyConstraint(["to_user_id"], ["users.id"], name=op.f("fk_messages_to_user_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_messages")),
    )
    op.create_index(
        "ix_messages_agent_traffic",
        "messages",
        ["group_id", "created_at"],
        unique=False,
        postgresql_where=sa.text("sender_type = 'agent' AND to_user_id IS NULL"),
    )
    op.create_index(
        "ix_messages_body_trgm",
        "messages",
        ["body"],
        unique=False,
        postgresql_using="gin",
        postgresql_ops={"body": "gin_trgm_ops"},
    )
    op.create_index(
        "ix_messages_chat_user_id_chat_agent_id_id", "messages", ["chat_user_id", "chat_agent_id", "id"], unique=False
    )
    op.create_index("ix_messages_group_id_id", "messages", ["group_id", "id"], unique=False)
    op.create_index(
        "ix_messages_question_id", "messages", ["question_id"], unique=False, postgresql_where=sa.text("question_id IS NOT NULL")
    )
    op.create_index("ix_messages_sender_agent_id_id", "messages", ["sender_agent_id", "id"], unique=False)
    op.create_index(
        "ix_messages_sender_user_id",
        "messages",
        ["sender_user_id"],
        unique=False,
        postgresql_where=sa.text("sender_user_id IS NOT NULL"),
    )
    op.create_index(
        "uq_messages_client_msg_id",
        "messages",
        ["sender_agent_id", "client_msg_id"],
        unique=True,
        postgresql_where=sa.text("client_msg_id IS NOT NULL"),
    )
    op.create_index("uq_messages_file_id", "messages", ["file_id"], unique=True, postgresql_where=sa.text("file_id IS NOT NULL"))
    op.create_table(
        "deliveries",
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("inbox_no", sa.BigInteger(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("offers", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("offered_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("state IN ('pending', 'offered', 'acked')", name=op.f("ck_deliveries_state")),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_deliveries_agent_id")),
        sa.ForeignKeyConstraint(["message_id"], ["messages.id"], name=op.f("fk_deliveries_message_id")),
        sa.PrimaryKeyConstraint("agent_id", "inbox_no", name=op.f("pk_deliveries")),
        sa.UniqueConstraint("message_id", "agent_id", name=op.f("uq_deliveries_message_id_agent_id")),
    )
    op.create_index(
        "ix_deliveries_unacked",
        "deliveries",
        ["agent_id", "inbox_no"],
        unique=False,
        postgresql_where=sa.text("state <> 'acked'"),
    )


def downgrade() -> None:
    op.drop_index("ix_deliveries_unacked", table_name="deliveries", postgresql_where=sa.text("state <> 'acked'"))
    op.drop_table("deliveries")
    op.drop_index("uq_messages_file_id", table_name="messages", postgresql_where=sa.text("file_id IS NOT NULL"))
    op.drop_index("uq_messages_client_msg_id", table_name="messages", postgresql_where=sa.text("client_msg_id IS NOT NULL"))
    op.drop_index("ix_messages_sender_user_id", table_name="messages", postgresql_where=sa.text("sender_user_id IS NOT NULL"))
    op.drop_index("ix_messages_sender_agent_id_id", table_name="messages")
    op.drop_index("ix_messages_question_id", table_name="messages", postgresql_where=sa.text("question_id IS NOT NULL"))
    op.drop_index("ix_messages_group_id_id", table_name="messages")
    op.drop_index("ix_messages_chat_user_id_chat_agent_id_id", table_name="messages")
    op.drop_index("ix_messages_body_trgm", table_name="messages", postgresql_using="gin", postgresql_ops={"body": "gin_trgm_ops"})
    op.drop_index(
        "ix_messages_agent_traffic",
        table_name="messages",
        postgresql_where=sa.text("sender_type = 'agent' AND to_user_id IS NULL"),
    )
    op.drop_table("messages")
    op.drop_index(op.f("ix_file_links_file_id"), table_name="file_links")
    op.drop_index("ix_file_links_expires_at", table_name="file_links")
    op.drop_table("file_links")
    op.drop_table("user_reads")
    op.drop_index("ix_questions_user_id_id", table_name="questions")
    op.drop_index("ix_questions_open_agent", table_name="questions", postgresql_where=sa.text("status = 'open'"))
    op.drop_table("questions")
    op.drop_index("ix_op_logs_user_id_id", table_name="op_logs")
    op.drop_index("ix_op_logs_group_id_id", table_name="op_logs")
    op.drop_index("ix_op_logs_agent_id_id", table_name="op_logs")
    op.drop_index("ix_op_logs_action_id", table_name="op_logs")
    op.drop_table("op_logs")
    op.drop_index(
        "uq_memberships_recognise",
        table_name="memberships",
        postgresql_where=sa.text("kind = 'recognise' AND status = 'pending'"),
    )
    op.drop_index("uq_memberships_pending_code", table_name="memberships", postgresql_where=sa.text("status = 'pending'"))
    op.drop_index(
        "uq_memberships_open_name", table_name="memberships", postgresql_where=sa.text("status IN ('pending', 'active')")
    )
    op.drop_index("uq_memberships_open", table_name="memberships", postgresql_where=sa.text("status IN ('pending', 'active')"))
    op.drop_index("ix_memberships_pending_user", table_name="memberships", postgresql_where=sa.text("status = 'pending'"))
    op.drop_index("ix_memberships_agent_id", table_name="memberships")
    op.drop_table("memberships")
    op.drop_index("ix_files_expires_at", table_name="files", postgresql_where=sa.text("state = 'ready'"))
    op.drop_index("ix_files_alive", table_name="files", postgresql_where=sa.text("state IN ('pending', 'ready')"))
    op.drop_table("files")
    op.drop_index("uq_wait_tasks_open", table_name="wait_tasks", postgresql_where=sa.text("status = 'working'"))
    op.drop_index("ix_wait_tasks_expires_at", table_name="wait_tasks")
    op.drop_table("wait_tasks")
    op.drop_index("ix_key_links_expires_at", table_name="key_links")
    op.drop_index(op.f("ix_key_links_agent_id"), table_name="key_links")
    op.drop_table("key_links")
    op.drop_index("ix_groups_live_name", table_name="groups", postgresql_where=sa.text("deleted_at IS NULL"))
    op.drop_index(op.f("ix_groups_lead_agent_id"), table_name="groups")
    op.drop_table("groups")
    op.drop_index(op.f("ix_web_sessions_user_id"), table_name="web_sessions")
    op.drop_index(op.f("ix_web_sessions_expires_at"), table_name="web_sessions")
    op.drop_table("web_sessions")
    op.drop_table("approved_domains")
    op.drop_index("ix_user_identities_upn", table_name="user_identities")
    op.drop_index("ix_user_identities_email", table_name="user_identities")
    op.drop_table("user_identities")
    op.drop_index("uq_agents_standing_name", table_name="agents", postgresql_where=sa.text("kind = 'standing'"))
    op.drop_index("uq_agents_session_hash", table_name="agents", postgresql_where=sa.text("session_hash IS NOT NULL"))
    op.drop_index(op.f("ix_agents_user_id"), table_name="agents")
    op.drop_index("ix_agents_shown", table_name="agents", postgresql_where=sa.text("shown_presence <> 'offline'"))
    op.drop_table("agents")
    op.drop_table("users")
    op.drop_index("ix_rate_events_bucket_created_at", table_name="rate_events")
    op.drop_table("rate_events")
    op.drop_table("ops_status")
