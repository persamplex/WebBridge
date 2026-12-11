"""Hierarchical policy overrides, separate from profile mappings."""
from alembic import op
import sqlalchemy as sa
revision="0007"
down_revision="0006"
branch_labels=None
depends_on=None

def upgrade():
    op.create_table("policy_settings",sa.Column("id",sa.Integer(),primary_key=True),
        sa.Column("revision",sa.Integer(),nullable=False),sa.Column("config",sa.Text(),nullable=False))
    op.execute("INSERT INTO policy_settings(id,revision,config) VALUES (1,0,'{}')")

def downgrade():
    op.drop_table("policy_settings")
