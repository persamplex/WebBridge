"""Correlate RPC events with their parent API execution."""
from alembic import op
import sqlalchemy as sa
revision="0008"
down_revision="0007"
branch_labels=None
depends_on=None

def upgrade():
    for name in ("trace_id","device_id","website_id","profile_id","model_id"):
        op.add_column("execution_events",sa.Column(name,sa.String(80),nullable=True))
    op.create_index("ix_execution_events_trace_id","execution_events",["trace_id"])

def downgrade():
    op.drop_index("ix_execution_events_trace_id",table_name="execution_events")
    for name in ("model_id","profile_id","website_id","device_id","trace_id"):
        op.drop_column("execution_events",name)
