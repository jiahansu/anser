"""clears the names of computers that were told while only the agent's user and administrators saw them

Revision ID: 0008
Revises: 0007
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The prompt promised that until now. The next save tells the name anew.
    op.execute("UPDATE agents SET host_name = NULL WHERE host_name IS NOT NULL")


def downgrade() -> None:
    """Nothing to bring back."""
