import asyncio,tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock
from fastapi import FastAPI,HTTPException
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge
from webbridge.topology import normalize,identities
from webbridge.auto_repair import digest,now
from webbridge.json_bridge import dumps

def call(name,args):return {"id":"call_fixture","type":"function","function":{"name":name,"arguments":dumps(args)}}
def message(content=None,calls=None):return {"choices":[{"message":{"content":content,"tool_calls":calls or []}}]}
async def run():
 with tempfile.TemporaryDirectory() as tmp:
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/test.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    async def admin():return True
    p=normalize(dict(name="target",profile="target",client_id="a",url="https://target.test/",version=1,status="ready",elements={}),migrating=True)
    agent=normalize(dict(name="agent",profile="agent",client_id="b",url="https://agent.test/",version=1,status="ready",elements={}),migrating=True)
    async def make():
        b=Bridge(FastAPI(),sessions,SimpleNamespace(items={"a":SimpleNamespace(extension_version="0.7.63"),"b":SimpleNamespace(extension_version="0.7.63")}),admin)
        b.models=AsyncMock(return_value=[p,agent]);b.get=AsyncMock(side_effect=lambda n:p if n=="target" else agent)
        await b.policies.load();await b.auto_repair.load();return b,b.auto_repair
    b,a=await make();seen=[];aid="model:agent"
    async def first(payload):
        seen.append((payload.webbridge.conversation_id,payload.messages[-1]["role"]))
        if payload.messages[-1]["role"]=="tool":raise HTTPException(504,"Temporary tool result timeout")
        return message(calls=[call("repair_probe",{"nonce":payload.tools[0]["function"]["parameters"]["properties"]["nonce"]["const"]})])
    a.complete=first
    result=await a.test(aid);assert result["stages"]["tool_result"]["status"]=="failed"
    b2,a2=await make();a2.agents[aid]["next_test"]=0
    async def resume(payload):
        seen.append((payload.webbridge.conversation_id,payload.messages[-1]["role"]))
        assert payload.messages[-1]["role"]=="tool"
        return message(payload.messages[-1]["content"])
    a2.complete=resume
    result=await a2.test(aid)
    assert result["passed"] and result["calls"]==1 and len({x[0] for x in seen})==1,seen
    ids=identities(p);key=digest(["model",ids["model_id"]])
    row={"id":key,"scope":"model","scope_id":ids["model_id"],"target":"target","count":3,"codes":{"response_missing":3},"attempts":0,"timeline":[],"created":now(),"updated":now(),"status":"Queued","evidence":[],"agent_calls":0,"successes":[]}
    a2.jobs[key]=row
    inv=await a2.inventory()
    async def inspect_then_fail(payload):
        if payload.messages[-1]["role"]=="tool":raise HTTPException(504,"temporary interruption")
        return message(calls=[call("inspect_target",{})])
    a2.complete=inspect_then_fail
    try:await a2.diagnose(row,p,None,inv[aid])
    except HTTPException:pass
    else:raise AssertionError("Expected interruption")
    assert row["planner"]["inspected"] and len(row["planner"]["messages"])==4
    b3,a3=await make();row=a3.jobs[key]
    async def finish(payload):
        assert payload.messages[-1]["role"]=="tool"
        return message(calls=[call("propose_repair",{"action":"verify","diagnosis":"Verified evidence"})])
    a3.complete=finish
    plan=await a3.diagnose(row,p,None,(await a3.inventory())[aid])
    assert plan["action"]=="verify" and row["agent_calls"]==3
    a3.complete=AsyncMock(side_effect=AssertionError("Completed plan must not invoke agent"))
    assert await a3.diagnose(row,p,None,(await a3.inventory())[aid])==plan
    assert "planner" not in (await a3.view())["incidents"][0]
    await db.dispose()
 print("PASS durable readiness Tool Result resume and planner checkpoint across restart; completed proposal reused without a model call")
if __name__=="__main__":asyncio.run(run())
