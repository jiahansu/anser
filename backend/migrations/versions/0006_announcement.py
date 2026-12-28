"""every group has an announcement

Revision ID: 0006
Revises: 0005
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BEFORE = "'message', 'progress', 'question', 'answer', 'file', 'system'"
_AFTER = "'message', 'progress', 'question', 'answer', 'file', 'announcement', 'system'"


def upgrade() -> None:
    op.drop_constraint(op.f("ck_messages_kind"), "messages", type_="check")
    op.create_check_constraint(op.f("ck_messages_kind"), "messages", f"kind IN ({_AFTER})")
    op.create_index("ix_messages_announcement", "messages", ["group_id", "id"], postgresql_where=sa.text("kind = 'announcement'"))


def downgrade() -> None:
    op.drop_index("ix_messages_announcement", table_name="messages", postgresql_where=sa.text("kind = 'announcement'"))
    # Nothing that somebody wrote is lost: each version becomes an ordinary message.
    op.execute(
        "UPDATE messages SET kind = 'message', body = coalesce(nullif(body, ''), '(announcement removed)') "
        "WHERE kind = 'announcement'"
    )
    op.drop_constraint(op.f("ck_messages_kind"), "messages", type_="check")
    op.create_check_constraint(op.f("ck_messages_kind"), "messages", f"kind IN ({_BEFORE})")
