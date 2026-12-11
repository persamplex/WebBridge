"""Regression for unique validation probes and terminal cancellation/mismatch."""
import asyncio,re
from collections import defaultdict
from copy import deepcopy
from types import SimpleNamespace
from webbridge.studio import Studio
from webbridge.topology import normalize

async def run():
    conn=SimpleNamespace(extension_version="0.7.51")
    loc=lambda tag,role,selector:{"role":role,"tag":tag,"selectors":[selector]}
    elements={"input":loc("textarea","input","#input"),"send":loc("button","send","#send"),"response":loc("div","response","#answer")}
    steps=[{"operation":"click","target":loc("button","action_option","#effort")}]
    model=normalize({"name":"site","client_id":"c","profile":"profile","url":"https://fixture.test/","version":1,"status":"draft","elements":{},"variants":{"m":{"status":"draft","revision":2,"steps":[],"activation_mode":"default","elements":elements,"workflows":{"reasoning_medium":steps}}}},migrating=True)
    records=[];tokens=[];mode="ok";entered=asyncio.Event()
    class Bridge:
        registry=SimpleNamespace(items={"c":conn})
        locks=defaultdict(asyncio.Lock)
        async def get(self,name):return deepcopy(model)
        async def save(self,m):
            normalized=normalize(m,previous=model)
            model.update(deepcopy(normalized));m.update(normalized)
            v=model["variants"]["m"]
            records.append((v["status"],v.get("validation_stage")))
        async def event(self,*a,**kw):pass
        async def rpc(self,dest,command,args,**kw):
            if command=="workflow":
                assert model["variants"]["m"]["validation_stage"]=="Testing reasoning_medium"
                return True
            assert command=="chat"
            expected=args["validation_expected"];tokens.append(expected)
            assert args["prompt"]=="Reply with exactly: "+expected
            assert model["variants"]["m"]["validation_stage"]=="Waiting for "+expected
            if mode=="cancel":
                entered.set();await asyncio.Event().wait()
            result=expected if mode=="ok" else "unexpected response"
            await kw["on_delta"](result)
            assert model["variants"]["m"]["validation_stage"]=="Checking response"
            return result
    async def clear(*a):pass
    b=Bridge();b.smart=SimpleNamespace(clear_availability=clear)
    s=Studio(b)
    async def validate():return await s.dispatch("c",conn,"variant_validate",{"name":"site","version":1,"variant":"m","variant_revision":2})
    for _ in range(2):
        v=(await validate())["variants"]["m"]
        assert v["status"]=="ready" and v["validated_revision"]==2 and v["validation"][0]["passed"],v
        assert "validation_stage" not in v and not s.validations
    assert len(set(tokens))==2 and all(re.fullmatch(r"MODEL-[A-F0-9]{8}",t) for t in tokens)
    mode="bad";v=(await validate())["variants"]["m"]
    assert v["status"]=="error" and v["validation"][0]["actual"]=="unexpected response",v
    mode="cancel";task=asyncio.create_task(validate());await entered.wait()
    assert (await s.dispatch("c",conn,"cancel_validation",{"name":"site"}))["cancelled"]
    v=(await task)["variants"]["m"]
    assert v["status"]=="draft" and "validation_stage" not in v and not s.validations,v
    assert model["elements"]=={} and v["elements"]==elements
    mode="ok";conn.extension_version="0.7.50";v=(await validate())["variants"]["m"]
    assert v["status"]=="ready" and tokens[-1]=="MODEL-731"
    print("PASS: actual Studio validation dispatch; unique tokens, stage updates, mismatch, cancellation, old-client compatibility, unchanged mappings")
if __name__=="__main__":asyncio.run(run())
