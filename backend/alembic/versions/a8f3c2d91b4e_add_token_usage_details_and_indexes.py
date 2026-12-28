"""add_token_usage_details_and_indexes

Revision ID: a8f3c2d91b4e
Revises: 2417549537ef
Create Date: 2026-12-28 13:40:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "a8f3c2d91b4e"
down_revision: Union[str, Sequence[str], None] = "2417549537ef"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "token_usage_logs",
        sa.Column("details", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_index(
        "ix_token_usage_logs_user_created",
        "token_usage_logs",
        ["user_id", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_token_usage_logs_user_project_created",
        "token_usage_logs",
        ["user_id", "project_id", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_generation_jobs_active_user",
        "generation_jobs",
        ["triggered_by"],
        unique=False,
        postgresql_where=sa.text("status IN ('queued', 'running') AND settled_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_generation_jobs_active_user",
        table_name="generation_jobs",
        postgresql_where=sa.text("status IN ('queued', 'running') AND settled_at IS NULL"),
    )
    op.drop_index(
        "ix_token_usage_logs_user_project_created",
        table_name="token_usage_logs",
    )
    op.drop_index(
        "ix_token_usage_logs_user_created",
        table_name="token_usage_logs",
    )
    op.drop_column("token_usage_logs", "details")
