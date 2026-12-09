"""API key scopes and persistent execution events."""
from alembic import op
import sqlalchemy as sa
revision="0003"
down_revision="0002"
branch_labels=None
depends_on=None
def upgrade():
    op.create_table("api_keys",sa.Column("id",sa.String(36),primary_key=True),sa.Column("name",sa.String(120),nullable=False),sa.Column("digest",sa.String(64),nullable=False,unique=True),sa.Column("scope",sa.Text(),nullable=False),sa.Column("created_at",sa.String(40),nullable=False),sa.Column("revoked",sa.Boolean(),nullable=False))
    op.create_table("execution_events",sa.Column("id",sa.String(36),primary_key=True),sa.Column("timestamp",sa.String(40),nullable=False),sa.Column("stage",sa.String(80),nullable=False),sa.Column("model",sa.String(80)),sa.Column("request_id",sa.String(36)),sa.Column("detail",sa.Text()))
    op.create_index("ix_execution_events_timestamp","execution_events",["timestamp"])
def downgrade():
    op.drop_index("ix_execution_events_timestamp",table_name="execution_events")
    op.drop_table("execution_events")
    op.drop_table("api_keys")
