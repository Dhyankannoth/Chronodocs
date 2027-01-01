"""add_project_doc_config

Revision ID: b4e9d1c2f7a1
Revises: a8f3c2d91b4e
Create Date: 2026-12-31 18:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "b4e9d1c2f7a1"
down_revision: Union[str, Sequence[str], None] = "a8f3c2d91b4e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column("doc_config", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("projects", "doc_config")
