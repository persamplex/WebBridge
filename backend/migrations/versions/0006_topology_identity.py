"""Add stable topology identities without changing API names or configuration."""
import json
from alembic import op
from sqlalchemy import text
from webbridge.topology import normalize
revision="0006"
down_revision="0005"
branch_labels=None
depends_on=None

def upgrade():
    db=op.get_bind()
    for name,raw in db.execute(text("SELECT name,config FROM web_models")).all():
        old=json.loads(raw)
        new=normalize(old,migrating=True)
        if new!=old:
            db.execute(text("UPDATE web_models SET config=:config WHERE name=:name"),{"name":name,"config":json.dumps(new)})

def downgrade():
    # Additive metadata is harmless to the legacy reader; retain stable IDs.
    pass
