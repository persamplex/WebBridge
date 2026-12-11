"""Scoped locator mutation, exact probe, revision check and rollback."""
import asyncio,tempfile
from types import SimpleNamespace
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge
from webbridge.topology import normalize,identities
from webbridge.auto_repair import digest,now

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    async def admin():return True
    b=Bridge(FastAPI(),async_sessionmaker(db,expire_on_commit=False),SimpleNamespace(items={"c":SimpleNamespace(extension_version="0.7.62")}),admin)
    await b.policies.load();await b.smart.load();await b.auto_repair.load()
    loc=lambda selector:{"role":"response","tag":"article","selectors":[selector],"phase":"chat","detection":"strict","hints":[]}
    old=loc("#old");candidate=loc('[data-message-author-role="assistant"]')
    v={"status":"ready","revision":7,"validated_version":1,"validated_revision":7,"activation_mode":"default","steps":[],"elements":{"response":old}}
    p=normalize(dict(name="site",profile="p",client_id="c",url="https://site.test/",version=1,status="draft",elements={},variants={"m":v,"other":{**v,"revision":8,"validated_revision":8}}),migrating=True)
    await b.save(p);p=await b.get("site")
    a=b.auto_repair;a.config["enabled"]=True
    ids=identities(p,"m");key=digest(["model",ids["model_id"]])
    row={"id":key,"scope":"model","scope_id":ids["model_id"],"target":"site/m","count":3,"codes":{"response_missing":3},"attempts":1,"timeline":[],"created":now(),"updated":now(),"status":"Queued"}
    a.jobs[key]=row;calls=[]
    from webbridge.execution_core import digest as journal_digest
    from webbridge.providers import destination
    import time
    j=b.execution_journal;await j.load()
    d=destination(p,"site/m")
    current=journal_digest({"elements":d["elements"],"session":d.get("session"),"version":p["version"],"variant_revision":p["variants"]["m"]["revision"]})
    legacy={"id":"old-run","key":"old-key","state":"UNCERTAIN","destination":"site/m","updated":time.time(),"possibly_sent":True,"reason":"Original response mapping changed; message not replayed","recover":{"mapping_hash":"0"*64}}
    still={"id":"current-run","key":"current-key","state":"UNCERTAIN","destination":"site/m","updated":time.time(),"possibly_sent":True,"reason":"response missing","recover":{"mapping_hash":current}}
    async with b.sessions() as dbs:
        await j._write(dbs,legacy);await j._write(dbs,still);await dbs.commit()
    blocking,old_ids=await a.mapping_blockers(p,"m")
    assert blocking==["current-run"] and old_ids==["old-run"],(blocking,old_ids)
    assert await a.mapping_busy(p,"m")
    async with b.sessions() as dbs:
        from sqlalchemy import text
        await dbs.execute(text("DELETE FROM execution_runs WHERE id='current-run'"));await dbs.commit()
    assert not await a.mapping_busy(p,"m")
    async with b.sessions() as dbs:
        retained=await j._latest(dbs,"old-key")
        assert retained==legacy

    async def rpc(model,command,args=None,**kw):
        assert command=="rule_health_probe" and not args["repair_actions"]
        calls.append(args)
        expected=args.get("repair_expected")
        if not expected:return {"status":"failed","reason":"old_mapping"}
        if args.get("repair_discover_response"):return {"status":"ready","answer":expected,"stream_events":1,"states":{},"candidate":candidate}
        assert model["elements"]["response"]["selectors"]==candidate["selectors"]
        return {"status":"ready","answer":expected,"stream_events":1,"states":{}}
    b.rpc=rpc
    await a.repair_mapping(row,p,"m")
    assert row["status"]=="Recovered",row
    result=await b.get("site")
    assert result["variants"]["m"]["revision"]==8 and result["variants"]["m"]["validated_revision"]==8
    assert result["variants"]["other"]==p["variants"]["other"] and len(calls)==4
    await a.rollback(row,True)
    result=await b.get("site")
    assert row["status"]=="Rolled Back" and result["variants"]["m"]["elements"]["response"]==old
    assert result["variants"]["m"]["revision"]==9
    # New composer path independently verifies two exact test turns.
    b.registry.items["c"].extension_version="0.7.64"
    p=await b.get("site")
    row.pop("change",None);row.pop("rolled_back",None);row["status"]="Queued";row["codes"]={"locator_missing":3}
    maps={k:{"role":k,"tag":tag,"selectors":[f"#home-{k}"],"phase":"home","detection":"strict","hints":[{"selectors":[f"#chat-{k}"],"tag":tag,"phase":"chat"}]} for k,tag in (("input","textarea"),("send","button"))}
    async def composer_rpc(model,command,args=None,**kw):
        assert command=="rule_health_probe"
        if args.get("repair_discover_composer"):return {"status":"ready","answer":args["repair_expected"],"second_answer":args["repair_second_expected"],"stream_events":1,"second_stream_events":1,"states":{},"composer_candidate":maps}
        if not model["elements"].get("input"):return {"status":"failed","reason":"old_composer"}
        assert model["elements"]["input"]["selectors"]==["#home-input"]
        return {"status":"ready","answer":args["repair_expected"],"second_answer":args["repair_second_expected"],"stream_events":1,"second_stream_events":1,"states":{}}
    b.rpc=composer_rpc
    await a.repair_mapping(row,p,"m",controls=True)
    assert row["status"]=="Recovered" and row["change"]["kind"]=="composer_locator",row
    result=await b.get("site")
    assert result["variants"]["m"]["elements"]["input"]["hints"][0]["phase"]=="chat" and result["variants"]["other"]==p["variants"]["other"]
    await a.rollback(row,True)
    result=await b.get("site")
    assert row["status"]=="Rolled Back" and "input" not in result["variants"]["m"]["elements"]
    await db.dispose()
 print("PASS locator repair isolated validation, scoped revision, sibling preservation and rollback")
if __name__=="__main__":asyncio.run(run())
