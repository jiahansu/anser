"""what people see an agent by: an icon on a tile, or a picture

Revision ID: 0018
Revises: 0017
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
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


def downgrade() -> None:
    for column in ("picture", "color", "icon"):
        op.drop_column("agents", column)
    op.drop_table("agent_pictures")
