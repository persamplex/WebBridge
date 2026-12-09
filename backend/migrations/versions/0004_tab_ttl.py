"""Per-browser idle conversation tab timeout."""
from alembic import op
import sqlalchemy as sa
revision="0004"
down_revision="0003"
branch_labels=None
depends_on=None
def upgrade():
    op.add_column("browser_clients",sa.Column("tab_ttl_seconds",sa.Integer(),nullable=False,server_default="0"))
def downgrade():
    op.drop_column("browser_clients","tab_ttl_seconds")
