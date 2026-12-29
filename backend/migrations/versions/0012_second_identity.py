"""an account may be signed in to by more than one provider

No row changes, and the release before goes on beside it: it asks only whether an account has an identity, and never takes a
Google one for its own.

Revision ID: 0012
Revises: 0011
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_unique_constraint(op.f("uq_user_identities_user_id_tid"), "user_identities", ["user_id", "tid"])
    op.drop_constraint(op.f("uq_user_identities_user_id"), "user_identities", type_="unique")


def downgrade() -> None:
    # The release before knows Microsoft alone. The accounts stay.
    identities = sa.table("user_identities", sa.column("tid"))
    op.execute(identities.delete().where(identities.c.tid == "accounts.google.com"))
    op.create_unique_constraint(op.f("uq_user_identities_user_id"), "user_identities", ["user_id"])
    op.drop_constraint(op.f("uq_user_identities_user_id_tid"), "user_identities", type_="unique")
