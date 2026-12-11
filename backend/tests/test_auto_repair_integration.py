"""Durable real policy/incident store, restricted agent protocol and repair lifecycle."""
import asyncio,json,tempfile,os,threading
from datetime import datetime,timezone,timedelta
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine,async_sessionmaker
from webbridge.db import Base
from webbridge.automation import Bridge,ChatInput
from webbridge.topology import normalize,identities
from webbridge.auto_repair import AutoRepair,repair_context,digest,now
from webbridge.policies import PolicyUpdate
from webbridge.context_manager import size
from webbridge.agent_manager import mode_settings

def tool_message(name,args):
    return {"choices":[{"message":{"content":None,"tool_calls":[{"id":"call_fixture","type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}}]}
def text_message(value):return {"choices":[{"message":{"content":value,"tool_calls":[]}}]}

def respond(messages,tools,bad=False):
    if bad:return text_message("Not a valid readiness proposal")
    if messages[-1]["role"]=="tool":
        if messages[-1]["content"].startswith("REPAIR-OK-"):return text_message(messages[-1]["content"])
        return tool_message("propose_repair",{"action":"verify","diagnosis":"Independent health probe required"})
    if any(t["function"]["name"]=="repair_probe" for t in tools):
        nonce=tools[0]["function"]["parameters"]["properties"]["nonce"]["const"]
        return tool_message("repair_probe",{"nonce":nonce})
    return tool_message("inspect_target",{})

class Provider(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_POST(self):
        value=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data=json.dumps(respond(value["messages"],value.get("tools",[]))).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)

async def run():
 with tempfile.TemporaryDirectory() as tmp:
    server=ThreadingHTTPServer(("127.0.0.1",0),Provider)
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    path=Path(tmp)/"providers.json";path.write_text(json.dumps({"independent":{"url":"http://127.0.0.1:"+str(server.server_port)+"/v1/chat/completions","model":"fixture","context_chars":80000}}))
    db=create_async_engine("sqlite+aiosqlite:///"+tmp+"/fixture.db")
    async with db.begin() as conn:await conn.run_sync(Base.metadata.create_all)
    sessions=async_sessionmaker(db,expire_on_commit=False)
    models=[normalize(dict(name=n,profile="p-"+n,client_id="d-"+n,url="https://"+n+".test/",version=1,status="ready",elements={}),migrating=True) for n in ("target","primary","backup","bad")]
    lookup={p["name"]:p for p in models}
    clients={"d-"+n:SimpleNamespace(extension_version="0.7.62") for n in lookup}
    async def admin():return True
    async def bridge():
        app=FastAPI();b=Bridge(app,sessions,SimpleNamespace(items=dict(clients)),admin)
        async def get(n):
            if n not in lookup:raise HTTPException(404,"Unknown")
            return lookup[n]
        b.get=get;b.models=AsyncMock(return_value=models)
        await b.policies.load();await b.auto_repair.load()
        async def complete(payload):
            assert repair_context.get()
            return respond(payload.messages,payload.tools or [],payload.model=="bad")
        b.auto_repair.complete=complete
        route=lambda path,method:next(r.endpoint for r in app.routes if getattr(r,"path",None)==path and method in r.methods)
        return b,route
    with patch.dict(os.environ,{"WEBBRIDGE_REPAIR_PROVIDERS":str(path)}):
      b,route=await bridge();a=b.auto_repair
      configure=route("/api/auto-repair","PUT")
      async def enable(primary="model:primary",fallback="auto",optimization=True):
        return await configure({"revision":a.config["revision"],"primary":primary,"fallback":fallback,"enabled":True,"optimization":optimization})
      assert (await a.view())["status"]=="Setup Required"
      try:await enable()
      except HTTPException as e:assert e.status_code==409
      else:raise AssertionError("Enabled without verified agent")
      b.registry.items.clear()
      assert (await a.test("model:bad"))["reason"]=="unavailable"
      b.registry.items.update(clients);a.agents["model:bad"]["next_test"]=0
      assert not (await a.test("model:bad"))["passed"]
      assert (await a.test("model:primary"))["passed"]
      assert (await a.test("model:backup"))["passed"]
      assert (await a.test("external:independent"))["passed"] # real HTTP transport
      assert (await enable())["operational"]
      assert (await a.choose())["id"]=="model:primary"
      b.registry.items.pop("d-primary")
      assert (await a.choose())["id"] in ("model:backup","external:independent")
      b.registry.items.clear()
      assert (await a.choose())["id"]=="external:independent"
      a.agents["external:independent"]["passed"]=False
      assert not (await a.view())["operational"] and (await a.view())["status"]=="Waiting for Repair Agent"
      b.registry.items.update(clients)
      assert (await a.view())["operational"]
      ids=identities(lookup["target"])
      # 300 independent failures plus duplicate stage evidence, no recursive
      # repair calls or arbitrary strings copied from event content.
      stamp=datetime.now(timezone.utc)-timedelta(seconds=30)
      events=[]
      def add(stage,detail,trace):
        nonlocal stamp
        stamp+=timedelta(microseconds=1)
        events.append({"id":"event-"+str(len(events)),"timestamp":stamp.isoformat(),"stage":stage,"model":"target","request_id":trace,"detail":detail,"trace_id":trace,**{k:ids[k] for k in ("device_id","website_id","profile_id","model_id")}})
      for i in range(300):add("chat.message_too_long",'{"confirmed_rejection":true}',"trace-"+str(i))
      add("chat.api_error","message_too_long","trace-299")
      add("repair.internal.chat.api_error","internal_error","repair-trace")
      add("chat.compact_context_recovered",'{"budget":30000,"configured_budget":50000}',"trace-298")
      add("chat.compact_context_recovered",'{"budget":28000,"configured_budget":50000}',"trace-299")
      async with sessions() as session:
        await session.execute(text("INSERT INTO execution_events(id,timestamp,stage,model,request_id,detail,trace_id,device_id,website_id,profile_id,model_id) VALUES (:id,:timestamp,:stage,:model,:request_id,:detail,:trace_id,:device_id,:website_id,:profile_id,:model_id)"),events);await session.commit()
      await a.scan()
      assert len(a.jobs)==1
      row=next(iter(a.jobs.values()))
      assert row["count"]==300 and len(row["successes"])==2 and len(row["evidence"])==100,row
      await a.scan();assert row["count"]==300
      assert (await a.choose(row))["id"]!="model:target"
      await b.policies.save("global","global",PolicyUpdate(revision=b.policies.revision,overrides={"execution":{"context_budget_chars":50000}}))
      calls=[]
      async def rpc(model,command,args=None,**kw):
        assert command=="rule_health_probe" and not args["repair_actions"]
        calls.append(args.get("repair_probe_chars",0))
        return {"status":"ready","answer":"PING-731","states":{},"prompt_chars":args.get("repair_probe_chars",0)}
      b.rpc=rpc
      async with b.locks["target"].shared():
        await a.process(row)
        assert row["status"]=="Waiting for Resources" and not calls
      b.registry.items.pop("d-target")
      await a.process(row);assert row["status"]=="Waiting for Browser" and not calls
      b.registry.items.update(clients)
      await a.process(row)
      assert row["status"]=="Recovered" and calls==[28000,28000],row
      assert b.policies.effective(lookup["target"])["effective"]["execution"]["context_budget_chars"]==28000
      assert b.policies.effective(lookup["backup"])["effective"]["execution"]["context_budget_chars"]==50000
      await a.rollback(row,True)
      assert row["status"]=="Rolled Back"
      assert b.policies.effective(lookup["target"])["effective"]["execution"]["context_budget_chars"]==50000
      # Simulate failure after a successful isolated candidate test.
      row.pop("change",None);row.pop("rolled_back",None);row["status"]="Queued"
      attempts=0
      async def failing(model,command,args=None,**kw):
        nonlocal attempts
        attempts+=1
        return {"status":"ready" if attempts==1 else "failed","answer":"PING-731" if attempts==1 else "WRONG","states":{},"prompt_chars":args.get("repair_probe_chars")}
      b.rpc=failing
      await a.process(row)
      assert row["status"]=="Rolled Back" and b.policies.effective(lookup["target"])["effective"]["execution"]["context_budget_chars"]==50000
      # Persisted pre-commit intent and post-commit configuration survive restart.
      row.pop("rolled_back",None);row["change"]={"before":{},"after":{"execution":{"context_budget_chars":28000}},"revision":b.policies.revision,"budget":28000}
      await a.transition(row,"Repairing","fixture_crash")
      await b.policies.save("model",ids["model_id"],PolicyUpdate(revision=b.policies.revision,overrides=row["change"]["after"]))
      b2,_=await bridge();a2=b2.auto_repair;b2.rpc=rpc
      persisted=a2.jobs[row["id"]];assert persisted["status"]=="Validating"
      await a2.process(persisted);assert persisted["status"]=="Recovered"
      await b2.policies.save("model",ids["model_id"],PolicyUpdate(revision=b2.policies.revision,overrides={"execution":{"context_budget_chars":27000}}))
      try:await a2.rollback(persisted,True)
      except HTTPException as e:assert e.status_code==409
      else:raise AssertionError("Rollback overwrote user edit")
      assert b2.policies.effective(lookup["target"])["effective"]["execution"]["context_budget_chars"]==27000
      # No usable repair agent is a wait, not Human Action Needed.
      persisted.pop("change",None);persisted["status"]="Queued";persisted["successes"]=[];persisted["codes"]={"response_missing":300}
      a2.agents["model:primary"]["passed"]=False;a2.agents["model:backup"]["passed"]=False;a2.agents["external:independent"]["passed"]=False
      await a2.process(persisted);assert persisted["status"]=="Waiting for Repair Agent"
      a2.agents["model:backup"]["passed"]=True
      await a2.process(persisted);assert persisted["status"]=="Recovered" and persisted["agent"]=="model:backup"
      await b2.policies.save("model",ids["model_id"],PolicyUpdate(revision=b2.policies.revision,overrides={"autonomous":{"enabled":False}}))
      await a2.process(persisted);assert persisted["status"]=="Disabled"
      # A broken repair model invalidates its readiness without spawning repair
      # recursion; another verified candidate may later continue the incident.
      await b2.policies.save("model",ids["model_id"],PolicyUpdate(revision=b2.policies.revision,overrides={}))
      a2.complete=AsyncMock(side_effect=RuntimeError("agent failure"))
      persisted["status"]="Queued";persisted["attempts"]=0
      await a2.process(persisted);assert persisted["status"]=="Waiting for Repair Agent" and not a2.agents["model:backup"]["passed"]
      assert len(a2.jobs)==1
    server.shutdown();server.server_close();await db.dispose()
 print("PASS real DB: setup gate, invalid/valid agent tool probes, real independent HTTP, outage/fallback/reconnect, 300-event aggregation, isolated tests, policy inheritance, active request deferral, successful repair, rollback, restart reconciliation, agent failure isolation")

if __name__=="__main__":asyncio.run(run())
