"""groups: an icon, a colour, a picture of their own

Revision ID: 0003
Revises: 0002
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("groups", sa.Column("icon", sa.Text(), nullable=True))
    # With a default in the database: the old version still serves, and creates groups, while this runs.
    op.add_column("groups", sa.Column("color", sa.Text(), server_default="slate", nullable=False))
    op.add_column("groups", sa.Column("picture", sa.Text(), nullable=True))
    op.create_table(
        "group_pictures",
        sa.Column("group_id", sa.Uuid(), nullable=False),
        sa.Column("image", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_group_pictures_group_id"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("group_id", name=op.f("pk_group_pictures")),
    )


def downgrade() -> None:
    op.drop_table("group_pictures")
    for column in ("picture", "color", "icon"):
        op.drop_column("groups", column)
