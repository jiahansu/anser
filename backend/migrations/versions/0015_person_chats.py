"""private chats of two people, and which news a person has seen

0015 to 0018 came with one release, while the one before serves beside them. So each keeps one of the large tables to itself and
takes that lock first: a page of that release holds one table and waits for the next, and must find it free.

Revision ID: 0015
Revises: 0014
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The last release without the news: of that one and of those before, nobody is told.
SEEN = "1.2.2"


def upgrade() -> None:
    op.add_column("users", sa.Column("news_seen", sa.Text(), nullable=True))
    users = sa.table("users", sa.column("news_seen", sa.Text()), sa.column("last_login_at"), sa.column("status", sa.Text()))
    # Whoever still waits for an approval is new when it comes: NULL.
    was_in = users.c.last_login_at.is_not(None) & users.c.status.in_(["active", "disabled"])
    op.execute(users.update().where(was_in).values(news_seen=SEEN))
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


def downgrade() -> None:
    op.drop_column("users", "news_seen")
    op.drop_table("person_chats")
