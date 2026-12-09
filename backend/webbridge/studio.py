"""Client-owned model editing protocol. Browser keys cannot edit other clients."""
import asyncio
import re
from urllib.parse import urlsplit
from uuid import uuid4
from fastapi import HTTPException
from pydantic import BaseModel, Field
from .automation import Locator, RecordedStep, now

ROLES={"input","send","response","stop","new_chat","completion"}

class Create(BaseModel):
    name: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$")
    url: str = Field(max_length=2048)
    tab_id: int = Field(ge=0)

class Edit(BaseModel):
    name: str
    version: int = Field(ge=1)
    role: str
    locator: Locator | None = None

class Validate(BaseModel):
    name: str
    version: int = Field(ge=1)
    results: list[dict] = Field(min_length=2,max_length=2)

class Studio:
    def __init__(self, bridge):
        self.bridge=bridge
        self.tasks=set()

    def schedule(self, client_id, connection, raw):
        if len(self.tasks)>=100:
            return
        task=asyncio.create_task(self.handle(client_id,connection,raw))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def handle(self, client_id, connection, raw):
        rid=raw.get("id")
        if not isinstance(rid,str) or len(rid)>80:return
        try:
            if self.bridge.registry.items.get(client_id) is not connection:
                raise HTTPException(401,"Browser disconnected")
            operation=raw.get("operation")
            data=raw.get("data") or {}
            result=await self.dispatch(client_id,connection,operation,data)
            if self.bridge.registry.items.get(client_id) is connection:
                await connection.socket.send_json({"type":"studio_result","id":rid,"result":result})
        except Exception as e:
            try:await connection.socket.send_json({"type":"studio_result","id":rid,"error":str(e.detail) if isinstance(e,HTTPException) else str(e)[:350]})
            except Exception:pass

    async def dispatch(self,client_id,connection,op,data):
        b=self.bridge
        if op=="list":
            return [m for m in await b.models() if m["client_id"]==client_id]
        if op=="create":
            d=Create.model_validate(data)
            u=urlsplit(d.url)
            if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password:
                raise HTTPException(422,"Unsupported website URL")
            async with b.locks[d.name]:
                if any(m["name"]==d.name for m in await b.models()):
                    raise HTTPException(409,"Model ID already exists")
                m={"name":d.name,"url":d.url,"client_id":client_id,"profile":str(uuid4()),"tab_id":d.tab_id,"elements":{},"workflows":{},"status":"draft","version":1,"validation":[]}
                await b.save(m)
                await b.event("studio.create",m["name"])
                return m
        if op=="import":
            from .automation import ImportInput
            d=ImportInput.model_validate({**data,"client_id":client_id})
            u=urlsplit(d.url)
            if u.scheme not in {"http","https"} or not u.hostname or u.username or u.password or not set(d.elements)<=ROLES:
                raise HTTPException(422,"Invalid import")
            if any(not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",k) or not 1<=len(v)<=50 for k,v in d.workflows.items()):
                raise HTTPException(422,"Invalid workflow")
            async with b.locks[d.name]:
                if any(m["name"]==d.name for m in await b.models()):raise HTTPException(409,"Model ID already exists")
                m={"name":d.name,"url":d.url,"client_id":client_id,"profile":str(uuid4()),"tab_id":int(data["tab_id"]),"elements":{k:v.model_dump() for k,v in d.elements.items()},"workflows":{k:[s.clean() for s in v] for k,v in d.workflows.items()},"status":"draft","version":1,"validation":[]}
                await b.save(m);return m
        name=data.get("name")
        if not isinstance(name,str) or len(name)>80:raise HTTPException(422,"Invalid model")
        async with b.locks[name]:
            m=await b.get(name)
            if m["client_id"]!=client_id:raise HTTPException(403,"Model belongs to another browser")
            if b.registry.items.get(client_id) is not connection:raise HTTPException(401,"Browser disconnected")
            if op=="bind":
                m["tab_id"]=int(data["tab_id"]);m["status"]="draft";m["validation"]=[];m["version"]+=1
                await b.save(m);return m
            if data.get("version")!=m["version"]:raise HTTPException(409,"Model changed. Reload the studio.")
            if op=="element":
                d=Edit.model_validate(data)
                if d.role not in ROLES:raise HTTPException(422,"Invalid element role")
                if d.locator:m["elements"][d.role]=d.locator.model_dump()
                else:m["elements"].pop(d.role,None)
                m["version"]+=1;m["status"]="draft";m["validation"]=[]
                await b.save(m);await b.event("studio.element",name,detail=d.role);return m
            if op=="workflow":
                action=data.get("action","")
                if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}",action):raise HTTPException(422,"Invalid action name")
                steps=data.get("steps")
                if not isinstance(steps,list) or not 1<=len(steps)<=50:raise HTTPException(422,"Invalid action steps")
                m.setdefault("workflows",{})[action]=[RecordedStep.model_validate(s).clean() for s in steps]
                m["version"]+=1;m["status"]="draft";m["validation"]=[]
                await b.save(m);return m
            if op=="validate":
                if not {"input","send","response"}<=m["elements"].keys():raise HTTPException(422,"Capture all required elements")
                # Execute validation via the existing server RPC, not a client assertion.
                m["status"]="draft";m["validation"]=[];await b.save(m)
                for expected in ("PING-731","PONG-842"):
                    start=now()
                    try:
                        count=0
                        async def observe(s):
                            nonlocal count
                            count+=1
                        result=await b.rpc(m,"chat",{"elements":m["elements"],"prompt":"Reply with exactly: "+expected},on_delta=observe)
                        passed=isinstance(result,str) and result.strip()==expected and count>0
                        m["validation"].append({"expected":expected,"actual":str(result)[:200],"started":start,"ended":now(),"stream_events":count,"passed":passed})
                        if not passed:break
                    except HTTPException as e:
                        m["validation"].append({"expected":expected,"error":str(e.detail),"passed":False,"started":start,"ended":now()});break
                m["status"]="ready" if len(m["validation"])==2 and all(r["passed"] for r in m["validation"]) else "error"
                await b.save(m);return m
            raise HTTPException(422,"Unknown studio operation")
