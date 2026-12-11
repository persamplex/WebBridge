"""Migrate existing per-device TTL into revisioned policy storage."""
from alembic import op
import sqlalchemy as sa
import json
revision="0009"
down_revision="0008"
branch_labels=None
depends_on=None

def upgrade():
    db=op.get_bind()
    row=db.execute(sa.text("SELECT revision,config FROM policy_settings WHERE id=1")).first()
    records=json.loads(row[1]) if row else {}
    for cid,ttl in db.execute(sa.text("SELECT id,tab_ttl_seconds FROM browser_clients")):
        records.setdefault("device:"+cid,{}).setdefault("idle_tabs",{"ttl_seconds":ttl})
    if row:
        db.execute(sa.text("UPDATE policy_settings SET revision=:r,config=:c WHERE id=1"),{"r":row[0]+1,"c":json.dumps(records)})
    else:
        db.execute(sa.text("INSERT INTO policy_settings(id,revision,config) VALUES (1,1,:c)"),{"c":json.dumps(records)})

def downgrade():
    pass
