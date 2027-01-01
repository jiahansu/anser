"""the messages that are there keep the rules of 0016, and the indexes of its columns

Reading goes on beside it; writing waits for the indexes alone.

Revision ID: 0017
Revises: 0016
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for rule in ("ck_messages_place", "ck_messages_between_people", "fk_messages_person_chat_id"):
        op.execute(f"ALTER TABLE messages VALIDATE CONSTRAINT {rule}")
    op.create_index(
        "ix_messages_person_chat_id_id",
        "messages",
        ["person_chat_id", "id"],
        postgresql_where=sa.text("person_chat_id IS NOT NULL"),
    )
    op.create_index("ix_messages_mentions", "messages", ["group_id", "id"], postgresql_where=sa.text("mentions IS NOT NULL"))


def downgrade() -> None:
    op.drop_index("ix_messages_mentions", table_name="messages")
    op.drop_index("ix_messages_person_chat_id_id", table_name="messages")
