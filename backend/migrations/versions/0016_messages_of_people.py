"""messages between two people, and who is called by name in one

No row is read here, so nobody waits for more than a moment: 0017 looks at those that are there.

Revision ID: 0016
Revises: 0015
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PLACE = "num_nonnulls(group_id, chat_agent_id, person_chat_id) = 1 AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)"
PLACE_BEFORE = "(group_id IS NULL) = (chat_agent_id IS NOT NULL) AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)"
BETWEEN_PEOPLE = (
    "person_chat_id IS NULL OR (sender_type = 'user' AND to_user_id IS NOT NULL AND to_user_id <> sender_user_id "
    "AND audience = 'direct' AND kind IN ('message', 'file') AND sender_agent_id IS NULL AND to_agent_id IS NULL "
    "AND question_id IS NULL)"
)


def upgrade() -> None:
    op.add_column("messages", sa.Column("person_chat_id", sa.Uuid(), nullable=True))
    op.add_column("messages", sa.Column("mentions", postgresql.JSONB(), nullable=True))
    op.create_foreign_key(
        op.f("fk_messages_person_chat_id"), "messages", "person_chats", ["person_chat_id"], ["id"], postgresql_not_valid=True
    )
    op.drop_constraint(op.f("ck_messages_place"), "messages", type_="check")
    op.create_check_constraint(op.f("ck_messages_place"), "messages", PLACE, postgresql_not_valid=True)
    op.create_check_constraint(op.f("ck_messages_between_people"), "messages", BETWEEN_PEOPLE, postgresql_not_valid=True)


def downgrade() -> None:
    op.drop_column("messages", "mentions")
    op.drop_constraint(op.f("ck_messages_between_people"), "messages", type_="check")
    op.drop_constraint(op.f("ck_messages_place"), "messages", type_="check")
    # Replies have no index (0011): with their key in place every row that goes would be looked for in the whole table.
    op.drop_constraint(op.f("fk_messages_reply_to_id"), "messages", type_="foreignkey")
    # No place of the release before can hold them. Their files go when their time is up.
    op.execute("DELETE FROM messages WHERE person_chat_id IS NOT NULL")
    op.create_foreign_key(op.f("fk_messages_reply_to_id"), "messages", "messages", ["reply_to_id"], ["id"])
    op.drop_constraint(op.f("fk_messages_person_chat_id"), "messages", type_="foreignkey")
    op.drop_column("messages", "person_chat_id")
    op.create_check_constraint(op.f("ck_messages_place"), "messages", PLACE_BEFORE)
