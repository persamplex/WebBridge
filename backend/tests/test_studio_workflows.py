import asyncio
from collections import defaultdict
from types import SimpleNamespace
from copy import deepcopy
from webbridge.studio import Studio

def test_studio_profile_and_variant_workflows_and_elements():
    async def exercise():
        conn=object()
        model={"name":"site","client_id":"client","version":1,"status":"draft","elements":{},"workflows":{},"variants":{"thinking":{"revision":0,"status":"draft","steps":[],"activation_mode":"default","workflows":{},"elements":{}}}}
        class Bridge:
            registry=SimpleNamespace(items={"client":conn})
            locks=defaultdict(asyncio.Lock)
            async def get(self,name): return deepcopy(model)
            async def save(self,m): model.update(deepcopy(m))
            async def event(self,*a,**kw): pass
        studio=Studio(Bridge())
        async def dispatch(op,**data):
            return await studio.dispatch("client",conn,op,{"name":"site","version":model["version"],**data})
        loc={"role":"action","tag":"button","selectors":["#mode"]}
        steps=[{"operation":"click","target":loc}]
        result=await dispatch("workflow",action="reasoning_high",steps=steps)
        assert result["workflows"]["reasoning_high"][0]["operation"]=="click"
        result=await dispatch("workflow",action="reasoning_high_confirm",steps=[{"operation":"verify","target":loc,"check":"text","fixed_value":"High"}])
        assert result["workflows"]["reasoning_high_confirm"][0]["fixed_value"]=="High"
        result=await dispatch("element",role="input",locator={"role":"input","tag":"textarea","selectors":["#input"]})
        assert result["elements"]["input"]["selectors"]==["#input"]
        result=await dispatch("variant_workflow",variant="thinking",variant_revision=0,action="reasoning_high",steps=steps)
        assert result["variants"]["thinking"]["workflows"]["reasoning_high"]
        result=await dispatch("variant_element",variant="thinking",variant_revision=1,role="input",locator={"role":"input","tag":"textarea","selectors":["#other"]})
        assert result["variants"]["thinking"]["elements"]["input"]["selectors"]==["#other"]
        assert result["elements"]["input"]["selectors"]==["#input"]
    asyncio.run(exercise())
