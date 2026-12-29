"""private groups: whose a group is, who is in it, who is invited

Empty tables only: the new release fills them at its first start, for the old one still writes while this runs
(app/services/first_people.py).

Revision ID: 0010
Revises: 0009
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("groups", sa.Column("public", sa.Boolean(), server_default=sa.text("false"), nullable=False))
    op.add_column("groups", sa.Column("owner_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(op.f("fk_groups_owner_id"), "groups", "users", ["owner_id"], ["id"])
    op.create_index(op.f("ix_groups_owner_id"), "groups", ["owner_id"])
    op.create_table(
        "group_people",
        sa.Column("group_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("added_by_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_group_people_group_id")),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_group_people_user_id")),
        sa.ForeignKeyConstraint(["added_by_id"], ["users.id"], name=op.f("fk_group_people_added_by_id")),
        sa.PrimaryKeyConstraint("group_id", "user_id", name=op.f("pk_group_people")),
    )
    op.create_index("ix_group_people_user_id_group_id", "group_people", ["user_id", "group_id"])
    op.create_table(
        "group_invitations",
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("invited_by_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("email = lower(email)", name=op.f("ck_group_invitations_email_lower")),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], name=op.f("fk_group_invitations_group_id")),
        sa.ForeignKeyConstraint(["invited_by_id"], ["users.id"], name=op.f("fk_group_invitations_invited_by_id")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_group_invitations")),
        sa.UniqueConstraint("group_id", "email", name=op.f("uq_group_invitations_group_id_email")),
    )
    op.create_index("ix_group_invitations_email", "group_invitations", ["email"])


def downgrade() -> None:
    op.drop_table("group_invitations")
    op.drop_table("group_people")
    op.drop_index(op.f("ix_groups_owner_id"), table_name="groups")
    op.drop_constraint(op.f("fk_groups_owner_id"), "groups", type_="foreignkey")
    op.drop_column("groups", "owner_id")
    op.drop_column("groups", "public")
