"""private chats of two people, which news a person has seen, what an agent wears, and who is called by name

The release before goes on beside it: it writes into the two other places alone.

Revision ID: 0015
Revises: 0014
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The last release without the news: of that one and of those before, nobody is told.
SEEN = "1.2.2"

PLACE = "num_nonnulls(group_id, chat_agent_id, person_chat_id) = 1 AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)"
PLACE_BEFORE = "(group_id IS NULL) = (chat_agent_id IS NOT NULL) AND (chat_agent_id IS NULL) = (chat_user_id IS NULL)"
BETWEEN_PEOPLE = (
    "person_chat_id IS NULL OR (sender_type = 'user' AND to_user_id IS NOT NULL AND to_user_id <> sender_user_id "
    "AND audience = 'direct' AND kind IN ('message', 'file') AND sender_agent_id IS NULL AND to_agent_id IS NULL "
    "AND question_id IS NULL)"
)


def upgrade() -> None:
    op.create_table(
        "person_chats",
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("low_id", sa.Uuid(), nullable=False),
        sa.Column("high_id", sa.Uuid(), nullable=False),
        sa.Column("low_read_id", sa.Uuid(), nullable=True),
        sa.Column("high_read_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("low_id < high_id", name=op.f("ck_person_chats_order")),
        sa.ForeignKeyConstraint(["low_id"], ["users.id"], name=op.f("fk_person_chats_low_id")),
        sa.ForeignKeyConstraint(["high_id"], ["users.id"], name=op.f("fk_person_chats_high_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_person_chats")),
        sa.UniqueConstraint("low_id", "high_id", name=op.f("uq_person_chats_low_id_high_id")),
    )
    op.create_index("ix_person_chats_high_id", "person_chats", ["high_id"])
    op.add_column("messages", sa.Column("person_chat_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(op.f("fk_messages_person_chat_id"), "messages", "person_chats", ["person_chat_id"], ["id"])
    op.create_index(
        "ix_messages_person_chat_id_id",
        "messages",
        ["person_chat_id", "id"],
        postgresql_where=sa.text("person_chat_id IS NOT NULL"),
    )
    op.drop_constraint(op.f("ck_messages_place"), "messages", type_="check")
    op.create_check_constraint(op.f("ck_messages_place"), "messages", PLACE)
    op.create_check_constraint(op.f("ck_messages_between_people"), "messages", BETWEEN_PEOPLE)

    op.add_column("users", sa.Column("news_seen", sa.Text(), nullable=True))
    users = sa.table("users", sa.column("news_seen", sa.Text()), sa.column("last_login_at"))
    op.execute(users.update().where(users.c.last_login_at.is_not(None)).values(news_seen=SEEN))

    op.add_column("agents", sa.Column("icon", sa.Text(), nullable=True))
    op.add_column("agents", sa.Column("color", sa.Text(), server_default="slate", nullable=False))
    op.add_column("agents", sa.Column("picture", sa.Text(), nullable=True))
    op.create_table(
        "agent_pictures",
        sa.Column("agent_id", sa.Uuid(), nullable=False),
        sa.Column("image", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], name=op.f("fk_agent_pictures_agent_id"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("agent_id", name=op.f("pk_agent_pictures")),
    )

    op.add_column("messages", sa.Column("mentions", postgresql.JSONB(), nullable=True))
    op.create_index("ix_messages_mentions", "messages", ["group_id", "id"], postgresql_where=sa.text("mentions IS NOT NULL"))


def downgrade() -> None:
    op.drop_index("ix_messages_mentions", table_name="messages")
    op.drop_column("messages", "mentions")
    op.drop_table("agent_pictures")
    for column in ("picture", "color", "icon"):
        op.drop_column("agents", column)
    op.drop_column("users", "news_seen")
    # No place of the release before can hold them. Their files go when their time is up.
    op.execute("DELETE FROM messages WHERE person_chat_id IS NOT NULL")
    op.drop_constraint(op.f("ck_messages_between_people"), "messages", type_="check")
    op.drop_constraint(op.f("ck_messages_place"), "messages", type_="check")
    op.create_check_constraint(op.f("ck_messages_place"), "messages", PLACE_BEFORE)
    op.drop_index("ix_messages_person_chat_id_id", table_name="messages")
    op.drop_constraint(op.f("fk_messages_person_chat_id"), "messages", type_="foreignkey")
    op.drop_column("messages", "person_chat_id")
    op.drop_table("person_chats")
