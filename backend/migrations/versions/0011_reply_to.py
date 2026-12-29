"""replies: the message that another one answers

One empty column: the old release goes on beside it and does not see it. No index: a message is never deleted.

Revision ID: 0011
Revises: 0010
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("messages", sa.Column("reply_to_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(op.f("fk_messages_reply_to_id"), "messages", "messages", ["reply_to_id"], ["id"])


def downgrade() -> None:
    op.drop_constraint(op.f("fk_messages_reply_to_id"), "messages", type_="foreignkey")
    op.drop_column("messages", "reply_to_id")
