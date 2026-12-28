"""files that people send from the web page, and what a file is by its bytes

Revision ID: 0005
Revises: 0004
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nothing is rewritten, and the version before this one goes on: what it writes fits every check.
    op.add_column("files", sa.Column("media_type", sa.Text(), nullable=True))
    op.add_column("files", sa.Column("seconds", sa.Integer(), nullable=True))
    for table, check in (("files", "one_sender"), ("file_links", "one_holder")):
        op.add_column(table, sa.Column("user_id", sa.Uuid(), nullable=True))
        op.create_foreign_key(op.f(f"fk_{table}_user_id"), table, "users", ["user_id"], ["id"])
        op.alter_column(table, "agent_id", nullable=True)
        op.create_check_constraint(op.f(f"ck_{table}_{check}"), table, "num_nonnulls(agent_id, user_id) = 1")
    op.alter_column("file_links", "key_epoch", nullable=True)
    op.create_check_constraint(op.f("ck_file_links_agent_has_epoch"), "file_links", "(agent_id IS NULL) = (key_epoch IS NULL)")
    op.create_index("ix_files_user_id", "files", ["user_id"], unique=False, postgresql_where=sa.text("user_id IS NOT NULL"))


def downgrade() -> None:
    # The version before knows no files of people: their messages stay, as plain ones that name the file.
    op.execute(
        "UPDATE messages SET kind = 'message', file_id = NULL, body = '[' || f.name || '] ' || body "
        "FROM files f WHERE f.id = messages.file_id AND f.user_id IS NOT NULL"
    )
    op.execute("DELETE FROM files WHERE user_id IS NOT NULL")
    op.drop_index("ix_files_user_id", table_name="files", postgresql_where=sa.text("user_id IS NOT NULL"))
    op.drop_constraint(op.f("ck_file_links_agent_has_epoch"), "file_links", type_="check")
    op.alter_column("file_links", "key_epoch", nullable=False)
    for table, check in (("file_links", "one_holder"), ("files", "one_sender")):
        op.drop_constraint(op.f(f"ck_{table}_{check}"), table, type_="check")
        op.alter_column(table, "agent_id", nullable=False)
        op.drop_constraint(op.f(f"fk_{table}_user_id"), table, type_="foreignkey")
        op.drop_column(table, "user_id")
    op.drop_column("files", "seconds")
    op.drop_column("files", "media_type")
