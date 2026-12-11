"""Durable execution journal. One owner per caller-scoped logical request.

The journal is not a claim that external side effects are exactly-once.
It records the last proven boundary, never authorizes replay after an
uncertain send, and separates a validated result from transport delivery.
"""
import asyncio
import hashlib
import json
import time
from copy import deepcopy
from uuid import uuid4
from datetime import datetime, timezone
from typing import Literal, TypedDict
from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import text

ACTIVE={"PREPARING","READY_TO_SEND","SUBMITTING","SUBMITTED","GENERATING","RESPONSE_DETECTED","RECOVERING"}
UNCERTAIN={"SUBMITTING","SUBMITTED","GENERATING","RESPONSE_DETECTED","RECOVERING","UNCERTAIN","EXTRACTED","RESPONSE_FAILED"}
TERMINAL={"OFFERED","PREPARE_FAILED","EXPIRED"}
DeliveryBoundary=Literal["failure","extracted","protocol_rejected","protocol_validated","repair"]
DeliveryAction=Literal["pre_send_only","readback_only","hold","validate","correct_new_turn","offer","propose_only"]
DeliveryReason=Literal["definite_no_send","possible_send","evidence_missing","readback_unavailable","manual_hold","validation_required","protocol_rejected","protocol_validated","repair_unverified","repair_verified","submission_unknown"]
DELIVERY_ACTIONS={"pre_send_only","readback_only","hold","validate","correct_new_turn","offer","propose_only"}
DELIVERY_REASONS={"definite_no_send","possible_send","evidence_missing","readback_unavailable","manual_hold","validation_required","protocol_rejected","protocol_validated","repair_unverified","repair_verified","submission_unknown"}
DELIVERY_BOUNDARIES={"failure","extracted","protocol_rejected","protocol_validated","repair"}
READBACK_REASONS={"cached_verified","evidence_missing","verified","verification_deadline","manual_hold","readback_error"}
class DeliveryDecision(TypedDict):
    action:DeliveryAction
    reason:DeliveryReason

def delivery_decision(boundary:DeliveryBoundary, row:dict|None=None, *, possible:bool=False,
                      has_turn_evidence:bool=False, can_readback:bool=False, manual:bool=False,
                      can_correct:bool=False, repair_ready:bool=False, proved_unsent:bool=False)->DeliveryDecision:
    # Shadow contract: never consult an error string or infer no send from
    # silence. Transport, validation and policy still make live decisions.
    if manual:return {"action":"hold","reason":"manual_hold"}
    if boundary=="repair":
        return {"action":"propose_only","reason":"repair_verified"} if repair_ready else {"action":"hold","reason":"repair_unverified"}
    if boundary=="protocol_rejected":
        return {"action":"correct_new_turn" if can_correct else "hold","reason":"protocol_rejected"}
    if boundary=="protocol_validated":return {"action":"offer","reason":"protocol_validated"}
    if boundary=="extracted":return {"action":"validate","reason":"validation_required"}
    if possible or row and (row.get("possibly_sent") or row.get("state") in UNCERTAIN):
        if not has_turn_evidence:return {"action":"hold","reason":"evidence_missing"}
        if not can_readback:return {"action":"hold","reason":"readback_unavailable"}
        return {"action":"readback_only","reason":"possible_send"}
    if proved_unsent or row and row.get("state") in ("READY_TO_SEND","PREPARE_FAILED"):
        return {"action":"pre_send_only","reason":"definite_no_send"}
    return {"action":"hold","reason":"submission_unknown"}

def readback_metric(data):
    if not isinstance(data,dict) or not isinstance(data.get("reason"),str) or data["reason"] not in READBACK_REASONS:return None
    numeric=("elapsed_ms","polls","snapshot_reads","cache_hits")
    if any(type(data.get(k)) is not int or not 0<=data[k]<=300000 for k in numeric):return None
    return {"reason":data["reason"],**{k:data[k] for k in numeric}}

def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def request_key(payload,request,playground=False,fresh_id=None):
    # Private and explicitly new conversations retain the previous semantics.
    if payload.webbridge.private_chat:return None
    auth=request.headers.get("authorization") or request.cookies.get("wb_session")
    if not auth:return None
    caller=hashlib.sha256(auth.encode()).hexdigest()
    value=payload.model_dump(mode="json",exclude={"stream"})
    fingerprint=digest(value)
    if playground or payload.webbridge.new_chat:
        return {"key":digest([caller,"fresh",fresh_id]),"fingerprint":fingerprint,"explicit":False,"caller":caller} if fresh_id else None
    idem=request.headers.get("idempotency-key") or request.headers.get("Idempotency-Key")
    if idem is not None and (not isinstance(idem,str) or not 1<=len(idem)<=128 or any(ord(c)<33 or ord(c)>126 for c in idem)):
        raise HTTPException(422,"Idempotency-Key must contain 1–128 printable non-space ASCII characters")
    return {"key":digest([caller,"explicit" if idem else "implicit",idem or fingerprint]),"fingerprint":fingerprint,"explicit":bool(idem),"caller":caller}

class ExecutionJournal:
    def __init__(self,sessions):
        self.sessions=sessions;self.ready=False;self.lock=asyncio.Lock();self.active={}
    async def load(self):
        if self.ready or self.sessions is None:return
        async with self.lock:
            if self.ready:return
            async with self.sessions() as db:
                await db.execute(text("CREATE TABLE IF NOT EXISTS execution_runs (id TEXT PRIMARY KEY, journal_key TEXT NOT NULL, state TEXT NOT NULL, updated REAL NOT NULL, record TEXT NOT NULL)"))
                await db.execute(text("CREATE INDEX IF NOT EXISTS execution_runs_key_idx ON execution_runs(journal_key,updated)"))
                await db.execute(text("CREATE INDEX IF NOT EXISTS execution_runs_updated_idx ON execution_runs(updated)"))
                await db.execute(text("CREATE TABLE IF NOT EXISTS execution_contexts (scope TEXT NOT NULL, conversation TEXT NOT NULL, prefix_hash TEXT NOT NULL, updated REAL NOT NULL, record TEXT NOT NULL, PRIMARY KEY(scope,conversation))"))
                await db.execute(text("CREATE INDEX IF NOT EXISTS execution_contexts_prefix_idx ON execution_contexts(scope,prefix_hash)"))
                await db.execute(text("CREATE TABLE IF NOT EXISTS mission_evidence (id TEXT PRIMARY KEY, scope TEXT NOT NULL, call_id TEXT NOT NULL, chars INTEGER NOT NULL, created REAL NOT NULL, content TEXT NOT NULL)"))
                await db.execute(text("CREATE INDEX IF NOT EXISTS mission_evidence_scope_idx ON mission_evidence(scope,created)"))
                rows=(await db.execute(text("SELECT record FROM execution_runs WHERE state IN ('PREPARING','READY_TO_SEND','SUBMITTING','SUBMITTED','GENERATING','RESPONSE_DETECTED','RECOVERING')"))).all()
                for (raw,) in rows:
                    row=json.loads(raw)
                    state="PREPARE_FAILED" if row["state"] in ("PREPARING","READY_TO_SEND") and not row.get("possibly_sent") else "UNCERTAIN"
                    self.transition(row,state,reason="process_restart")
                    await self._write(db,row)
                await db.commit()
            self.ready=True
    @staticmethod
    def transition(row,state,**data):
        stamp=time.time()
        row.update(data)
        if row.get("state")!=state:
            row.setdefault("timeline",[]).append({"state":state,"at":stamp})
            row["timeline"]=row["timeline"][-120:]
        row.update(state=state,updated=stamp,revision=row.get("revision",0)+1)
    async def _write(self,db,row):
        await db.execute(text("INSERT INTO execution_runs(id,journal_key,state,updated,record) VALUES (:id,:key,:state,:updated,:record) ON CONFLICT(id) DO UPDATE SET state=:state,updated=:updated,record=:record"),{"id":row["id"],"key":row["key"],"state":row["state"],"updated":row["updated"],"record":json.dumps(row,ensure_ascii=False,separators=(",",":"))})
    async def _latest(self,db,key):
        row=(await db.execute(text("SELECT record FROM execution_runs WHERE journal_key=:key ORDER BY updated DESC LIMIT 1"),{"key":key})).first()
        return json.loads(row[0]) if row else None
    async def inspect(self,identity):
        if not identity or self.sessions is None:return None
        await self.load()
        async with self.lock:
            owner=self.active.get(identity["key"])
            async with self.sessions() as db:row=await self._latest(db,identity["key"])
            if row and row["fingerprint"]!=identity["fingerprint"]:raise HTTPException(409,"Idempotency-Key was already used for a different request")
        if owner:
            # Join a running logical operation instead of allocating another
            # tab. This is bounded outcome waiting, not live stream fanout.
            try:await asyncio.wait_for(owner[1].wait(),20)
            except TimeoutError:raise HTTPException(409,"Identical execution is still active; retry the same operation",headers={"Retry-After":"3"})
            async with self.lock:
                async with self.sessions() as db:
                    result=(await db.execute(text("SELECT record FROM execution_runs WHERE id=:id"),{"id":owner[2]})).first()
                row=json.loads(result[0]) if result else None
                if row and row.get("result") is not None:row["joined"]=True
                elif identity["key"] in self.active:raise HTTPException(409,"Identical execution recovery is active",headers={"Retry-After":"3"})
        if row and row.get("result") and time.time()-row.get("validated_at",row["updated"])>86400:
            if identity["explicit"] or row["state"]!="OFFERED":raise HTTPException(409,"Stored response expired; use an explicit new request")
        return row
    async def begin(self,identity,prior,rid,metadata):
        if not identity or self.sessions is None:return None
        await self.load()
        async with self.lock:
            if identity["key"] in self.active:raise HTTPException(409,"Identical execution is active")
            async with self.sessions() as db:
                latest=await self._latest(db,identity["key"])
                if (latest or {}).get("id")!=(prior or {}).get("id") or (latest or {}).get("revision")!=(prior or {}).get("revision"):
                    raise HTTPException(409,"Execution state changed; request not submitted")
                resume=latest and latest["state"] in UNCERTAIN
                row=deepcopy(latest) if resume else {"id":rid,**identity,"created":time.time(),"timeline":[],"possibly_sent":False}
                row.pop("joined",None)
                row["lease"]=str(uuid4())
                self.transition(row,"RECOVERING" if resume else "PREPARING",**metadata)
                await self._write(db,row);await db.commit()
                self.active[identity["key"]]=(row["lease"],asyncio.Event(),row["id"])
                return row
    async def update(self,row,state,**data):
        if row is None:return
        async with self.lock:
            owner=self.active.get(row["key"])
            if not owner or owner[0]!=row.get("lease"):raise RuntimeError("Execution ownership changed")
            # Mutate in memory only after committing, so a failed disk write
            # never advances the authoritative boundary.
            new=deepcopy(row);self.transition(new,state,**data)
            async with self.sessions() as db:
                await self._write(db,new);await db.commit()
            row.clear();row.update(new)
    async def release(self,row):
        if row is None:return
        async with self.lock:
            owner=self.active.get(row["key"])
            if owner and owner[0]==row.get("lease"):
                self.active.pop(row["key"],None);owner[1].set()
    async def adopt_extracted(self,identity,prior,result):
        async with self.lock:
            if identity["key"] in self.active:raise HTTPException(409,"Identical execution is active")
            async with self.sessions() as db:
                row=await self._latest(db,identity["key"])
                if not row or row["id"]!=prior["id"] or row["revision"]!=prior["revision"] or row["state"]!="EXTRACTED":
                    raise HTTPException(409,"Execution evidence changed; message not replayed")
                self.transition(row,"VALIDATED",result=deepcopy(result),raw=None,repair=None,validated_at=time.time())
                await self._write(db,row);await db.commit()
                return row
    async def offered(self,row):
        if row is None:return
        await self.update(row,"OFFERED",offered_at=time.time())
    async def offer_if_current(self,row):
        async with self.lock:
            if row["key"] in self.active:return
            async with self.sessions() as db:
                current=await self._latest(db,row["key"])
                if current and current["id"]==row["id"] and current["state"]=="VALIDATED":
                    self.transition(current,"OFFERED",offered_at=time.time())
                    await self._write(db,current);await db.commit()
    async def get_context(self,scope,conversation=None,prefix_hash=None):
        if self.sessions is None:return None
        await self.load()
        async with self.sessions() as db:
            if conversation is not None:
                rows=(await db.execute(text("SELECT record FROM execution_contexts WHERE scope=:scope AND conversation=:conversation AND updated>:cutoff"),{"scope":scope,"conversation":conversation,"cutoff":time.time()-86400})).all()
            else:
                rows=(await db.execute(text("SELECT record FROM execution_contexts WHERE scope=:scope AND prefix_hash=:hash AND updated>:cutoff LIMIT 2"),{"scope":scope,"hash":prefix_hash,"cutoff":time.time()-86400})).all()
        # Multiple conversations with the same prefix are ambiguous, not
        # evidence that a particular subagent owns an existing tab.
        return json.loads(rows[0][0]) if len(rows)==1 else None
    async def save_context(self,scope,conversation,prefix):
        if self.sessions is None:return
        await self.load()
        async with self.lock:
            async with self.sessions() as db:
                await db.execute(text("INSERT INTO execution_contexts(scope,conversation,prefix_hash,updated,record) VALUES (:scope,:conversation,:hash,:updated,:record) ON CONFLICT(scope,conversation) DO UPDATE SET prefix_hash=:hash,updated=:updated,record=:record"),{"scope":scope,"conversation":conversation,"hash":prefix[1],"updated":time.time(),"record":json.dumps({"conversation":conversation,"prefix":prefix})})
                await db.commit()
    async def archive(self,row,scope,messages):
        if row is None:return
        # Archive the exact text supplied by the caller, including its own
        # truncation markers. Never invent the unavailable remainder.
        candidates={}
        known_calls={call["id"] for message in messages for call in message.get("tool_calls",[])}
        for message in messages:
            if message.get("role")!="tool" or not isinstance(message.get("content"),str) or message.get("tool_call_id") not in known_calls:continue
            call=message["tool_call_id"];value=message["content"]
            key=digest([scope,call,value])
            candidates[key]={"id":key,"scope":scope,"call_id":call,"chars":len(value),"created":time.time(),"content":value}
        if not candidates:return
        async with self.lock:
            async with self.sessions() as db:
                existing={x[0] for x in (await db.execute(text("SELECT id FROM mission_evidence WHERE scope=:scope"),{"scope":scope})).all()}
                total=(await db.execute(text("SELECT COALESCE(SUM(chars),0) FROM mission_evidence"))).scalar_one()
                local=(await db.execute(text("SELECT COALESCE(SUM(chars),0) FROM mission_evidence WHERE scope=:scope"),{"scope":scope})).scalar_one()
                added=[];omitted=0
                for key,entry in candidates.items():
                    if key in existing:continue
                    n=entry["chars"]
                    if n>2000000 or total+n>32000000 or local+n>8000000 or len(existing)+len(added)>=2000:
                        omitted+=1;continue
                    added.append(entry);total+=n;local+=n
                if added:
                    await db.execute(text("INSERT INTO mission_evidence(id,scope,call_id,chars,created,content) VALUES (:id,:scope,:call_id,:chars,:created,:content) ON CONFLICT(id) DO NOTHING"),added)
                new=deepcopy(row);self.transition(new,row["state"],archive_scope=scope,archive_count=len(existing)+len(added),archive_chars=local,archive_omitted=omitted)
                await self._write(db,new);await db.commit();row.clear();row.update(new)
    async def evidence_excerpt(self,scope,ref):
        if self.sessions is None:return None
        await self.load()
        async with self.sessions() as db:
            rows=(await db.execute(text("SELECT content FROM mission_evidence WHERE scope=:scope AND call_id=:call AND created>:cutoff LIMIT 2"),{"scope":scope,"call":ref["call_id"],"cutoff":time.time()-86400})).all()
        if len(rows)!=1:return None
        value=rows[0][0];start=ref["offset"]
        if start>=len(value) and start!=0:return None
        end=min(len(value),start+ref["length"])
        return {"call_id":ref["call_id"],"offset":start,"end":end,"total_chars":len(value),"content":value[start:end],"source":"mission_archive","historical_only":True}
    async def validate_parent(self,parent_id,caller,mission_group,scope):
        if not parent_id:return
        await self.load()
        async with self.sessions() as db:
            raw=(await db.execute(text("SELECT record FROM execution_runs WHERE id=:id"),{"id":parent_id})).first()
        row=json.loads(raw[0]) if raw else None
        if not row or row.get("caller")!=caller or row.get("mission_group")!=mission_group:
            raise HTTPException(422,"Parent execution is not part of this caller's declared mission")
        if scope and row["destination"] not in scope:raise HTTPException(403,"Parent destination access denied")
    async def evidence(self,run_id,caller,scope,entry=None,offset=0,limit=20000):
        if self.sessions is None:raise HTTPException(404,"Execution not found")
        await self.load()
        async with self.sessions() as db:
            raw=(await db.execute(text("SELECT record FROM execution_runs WHERE id=:id"),{"id":run_id})).first()
            row=json.loads(raw[0]) if raw else None
            if not row or row.get("caller")!=caller:raise HTTPException(404,"Execution not found")
            if scope and (row["destination"] not in scope or row["profile_name"]!=row["destination"].split("/")[0] and row["profile_name"] not in scope):raise HTTPException(403,"Destination access denied")
            archive=row.get("archive_scope")
            cutoff=time.time()-86400
            if entry is None:
                rows=(await db.execute(text("SELECT id,call_id,chars,created FROM mission_evidence WHERE scope=:scope AND created>:cutoff ORDER BY created DESC LIMIT 2000"),{"scope":archive,"cutoff":cutoff})).all()
                return {"entries":[dict(x._mapping) for x in rows],"omitted":row.get("archive_omitted",0)}
            result=(await db.execute(text("SELECT id,call_id,chars,content FROM mission_evidence WHERE scope=:scope AND id=:id AND created>:cutoff"),{"scope":archive,"id":entry,"cutoff":cutoff})).first()
            if not result:raise HTTPException(404,"Evidence not found")
            offset=max(0,offset);limit=min(100000,max(1,limit))
            content=result[3][offset:offset+limit]
            return {"id":result[0],"call_id":result[1],"chars":result[2],"offset":offset,"content":content,"next_offset":offset+len(content) if offset+len(content)<result[2] else None}
    async def prune(self):
        # Keep unresolved-send tombstones; expire sensitive response bodies.
        # Successful implicit requests have no permanent duplicate lock.
        if self.sessions is None:return
        await self.load()
        async with self.lock:
            async with self.sessions() as db:
                await db.execute(text("DELETE FROM mission_evidence WHERE created<:cutoff"),{"cutoff":time.time()-86400})
                await db.execute(text("DELETE FROM execution_contexts WHERE updated<:cutoff"),{"cutoff":time.time()-86400})
                rows=(await db.execute(text("SELECT record FROM execution_runs WHERE updated<:cutoff OR state IN ('UNCERTAIN','RESPONSE_FAILED')"),{"cutoff":time.time()-86400})).all()
                for (raw,) in rows:
                    row=json.loads(raw)
                    if row["key"] in self.active:continue
                    deadline=(row.get("recover") or {}).get("until")
                    if row["updated"]>time.time()-86400 and not (row["state"] in UNCERTAIN and isinstance(deadline,(int,float)) and deadline<=time.time()):continue
                    if row["state"]=="OFFERED" and not row["explicit"] or row["state"]=="PREPARE_FAILED":
                        await db.execute(text("DELETE FROM execution_runs WHERE id=:id"),{"id":row["id"]});continue
                    if row.get("raw") is not None or row.get("result") is not None or row.get("recover") is not None or row.get("repair") is not None:
                        for k in ("raw","result","recover","repair"):row.pop(k,None)
                        self.transition(row,"EXPIRED",reason="response_retention_elapsed")
                        await self._write(db,row)
                await db.commit()
    async def list(self,limit=150):
        if self.sessions is None:return []
        await self.load()
        async with self.sessions() as db:
            rows=(await db.execute(text("SELECT record FROM execution_runs ORDER BY updated DESC LIMIT :limit"),{"limit":min(500,max(1,limit))})).all()
        # Metadata only: do not expose prompts, tool args, output or caller digests.
        public=("id","state","created","updated","destination","public_model","conversation","timeline","possibly_sent","reason","attempt","context_chars","policy_revision","context_reuse","recovery_count","validated_at","offered_at","archive_count","archive_chars","archive_omitted","mission_id","agent_id","parent_execution_id","mission_group","error_code")
        return [{**{k:r.get(k) for k in public},"has_result":r.get("result") is not None,"has_raw":r.get("raw") is not None,"explicit_idempotency":r.get("explicit",False),"active":r["key"] in self.active} for (raw,) in rows if (r:=json.loads(raw))]

def replay_response(row,payload,on_offered=None):
    """Stable tool IDs and completion ID; no browser action, no re-normalization."""
    result=deepcopy(row["result"])
    finish=result.pop("finish_reason")
    created=int(row["created"])
    base={"id":row["id"],"created":created,"model":row["public_model"]}
    if not payload.stream:
        return {**base,"object":"chat.completion","choices":[{"index":0,"message":result,"finish_reason":finish}]}
    async def frames():
        def frame(delta,reason=None):
            return "data: "+json.dumps({**base,"object":"chat.completion.chunk","choices":[{"index":0,"delta":delta,"finish_reason":reason}]},ensure_ascii=False)+"\n\n"
        yield frame({"role":"assistant"})
        if result.get("content"):yield frame({"content":result["content"]})
        if result.get("refusal"):yield frame({"refusal":result["refusal"]})
        for i,call in enumerate(result.get("tool_calls",[])):yield frame({"tool_calls":[{"index":i,**call}]})
        yield frame({},finish)
        # Clients often close as soon as DONE arrives. Record the completed
        # transport offer after the finish frame, before the final sentinel.
        if on_offered:
            try:await on_offered()
            except Exception:
                import logging
                logging.getLogger("webbridge").exception("Could not record replay transport offer")
        yield "data: [DONE]\n\n"
    return StreamingResponse(frames(),media_type="text/event-stream",headers={"Cache-Control":"no-cache","X-Accel-Buffering":"no","X-WebBridge-Replayed":"true"})
