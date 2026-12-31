"""a person's picture: the bytes in a table of their own, and where its owner wants it from

Revision ID: 0014
Revises: 0013
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_pictures",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("image", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_user_pictures_user_id"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_user_pictures")),
    )
    op.add_column("users", sa.Column("picture", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("picture_from", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("picture_asked_at", sa.DateTime(timezone=True), nullable=True))
    op.create_unique_constraint(op.f("uq_users_picture"), "users", ["picture"])


def downgrade() -> None:
    op.drop_constraint(op.f("uq_users_picture"), "users", type_="unique")
    op.drop_column("users", "picture_asked_at")
    op.drop_column("users", "picture_from")
    op.drop_column("users", "picture")
    op.drop_table("user_pictures")
