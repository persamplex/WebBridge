import asyncio
from collections import defaultdict
from copy import deepcopy
from types import SimpleNamespace
from webbridge.studio import Studio
from webbridge.topology import normalize,tree
from webbridge.providers import visible_models,variant_ready

def test_variant_validation_persists_after_save_replaces_nested_dicts():
    async def exercise():
        conn=object()
        model=normalize({"name":"site","client_id":"client","profile":"profile","url":"https://example.test/","version":11,"status":"draft","elements":{r:{"role":r,"tag":"div","selectors":["#"+r]} for r in ("input","send","response")},"workflows":{},"variants":{"thinking":{"revision":8,"status":"draft","steps":[],"activation_mode":"default","workflows":{},"elements":{}}}})
        class Bridge:
            registry=SimpleNamespace(items={"client":conn})
            locks=defaultdict(asyncio.Lock)
            fail=False
            async def get(self,name):return deepcopy(model)
            async def save(self,m):
                normalized=normalize(m,previous=model)
                model.update(deepcopy(normalized))
                m.update(normalized)
            async def rpc(self,dest,cmd,args,on_delta=None,**kw):
                assert dest["destination_id"]=="site/thinking"
                assert model["variants"]["thinking"]["status"]=="validating"
                if self.fail:raise RuntimeError("fixture failure")
                await on_delta("MODEL-731")
                return "MODEL-731"
        bridge=Bridge()
        studio=Studio(bridge)
        async def validate():return await studio.dispatch("client",conn,"variant_validate",{"name":"site","variant":"thinking","version":11,"variant_revision":8})
        result=await validate()
        assert result["variants"]["thinking"]["status"]=="ready"
        assert variant_ready(model,model["variants"]["thinking"])
        assert list(visible_models(model,[]))==["site/thinking"]
        assert tree([model],[])["devices"][0]["websites"][0]["profiles"][0]["models"][1]["configuration_status"]=="ready"
        bridge.fail=True
        result=await validate()
        assert result["variants"]["thinking"]["status"]=="error"
        assert model["variants"]["thinking"]["validation"][0]["error"]=="fixture failure"
        assert not list(visible_models(model,[]))
    asyncio.run(exercise())
