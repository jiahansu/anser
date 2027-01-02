"""what an agent is for, in the words of its user

Revision ID: 0021
Revises: 0020
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("agents", sa.Column("purpose", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("agents", "purpose")
