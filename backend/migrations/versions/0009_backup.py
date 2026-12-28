"""regular backups: what administrators set, and the host's journal

Revision ID: 0009
Revises: 0008
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The row `backup` of ops_status stays: a release that is taken back reads it.
    op.create_table(
        "backup_settings",
        sa.Column("id", sa.Integer(), autoincrement=False, server_default=sa.text("1"), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("every", sa.Text(), server_default="day", nullable=False),
        sa.Column("hours", sa.Integer(), server_default=sa.text("6"), nullable=False),
        sa.Column("weekday", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("monthday", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("at_time", sa.Text(), server_default="03:30", nullable=False),
        sa.Column("keep", sa.Integer(), server_default=sa.text("5"), nullable=False),
        sa.Column("target", sa.Text(), server_default="here", nullable=False),
        sa.Column("asked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("asked_by_id", sa.Uuid(), nullable=True),
        sa.Column("changed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("id = 1", name=op.f("ck_backup_settings_one_row")),
        sa.CheckConstraint("every IN ('hours', 'day', 'week', 'month')", name=op.f("ck_backup_settings_every")),
        sa.CheckConstraint("hours IN (1, 2, 3, 4, 6, 8, 12)", name=op.f("ck_backup_settings_hours")),
        sa.CheckConstraint("weekday BETWEEN 1 AND 7", name=op.f("ck_backup_settings_weekday")),
        sa.CheckConstraint("monthday BETWEEN 1 AND 31", name=op.f("ck_backup_settings_monthday")),
        sa.CheckConstraint("at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'", name=op.f("ck_backup_settings_at_time")),
        sa.CheckConstraint("keep BETWEEN 5 AND 60", name=op.f("ck_backup_settings_keep")),
        sa.CheckConstraint("target ~ '^[a-z0-9][a-z0-9-]{0,30}$'", name=op.f("ck_backup_settings_target")),
        sa.ForeignKeyConstraint(["asked_by_id"], ["users.id"], name=op.f("fk_backup_settings_asked_by_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_backup_settings")),
    )
    op.create_table(
        "backup_runs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column("target", sa.Text(), nullable=True),
        sa.Column("generation", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bytes", sa.BigInteger(), nullable=True),
        sa.Column("added", sa.BigInteger(), nullable=True),
        sa.Column("mended", sa.Integer(), nullable=True),
        sa.Column("problem", sa.Text(), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("asked_by_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint("kind IN ('scheduled', 'manual', 'test')", name=op.f("ck_backup_runs_kind")),
        sa.CheckConstraint("state IN ('running', 'done', 'failed', 'interrupted')", name=op.f("ck_backup_runs_state")),
        sa.CheckConstraint("(state = 'running') = (ended_at IS NULL)", name=op.f("ck_backup_runs_ended")),
        sa.ForeignKeyConstraint(["asked_by_id"], ["users.id"], name=op.f("fk_backup_runs_asked_by_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_backup_runs")),
    )


def downgrade() -> None:
    op.drop_table("backup_runs")
    op.drop_table("backup_settings")
