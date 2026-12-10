"""Persistent opt-in Smart Engine settings and caller-isolated affinity."""
from alembic import op
import sqlalchemy as sa
revision="0005"
down_revision="0004"
branch_labels=None
depends_on=None

def upgrade():
    if op.get_bind().dialect.name!="sqlite":
        op.alter_column("execution_events","model",type_=sa.String(161),existing_type=sa.String(80))
        op.alter_column("execution_events","request_id",type_=sa.String(80),existing_type=sa.String(36))
    op.create_table("smart_engine_config",sa.Column("id",sa.Integer(),primary_key=True),sa.Column("config",sa.Text(),nullable=False))
    op.create_table("smart_engine_affinity",sa.Column("id",sa.String(64),primary_key=True),sa.Column("destination",sa.String(161),nullable=False),sa.Column("identity",sa.String(64),nullable=False))

def downgrade():
    op.drop_table("smart_engine_affinity")
    op.drop_table("smart_engine_config")
