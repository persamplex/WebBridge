import asyncio,json,unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock
from webbridge.context_manager import compact,size,ContextOverflow
from webbridge import json_bridge as jb
from webbridge.smart_engine import Engine,EngineConfig
from webbridge.topology import normalize
from webbridge.providers import destination

class Reliability(unittest.TestCase):
 def test_large_active_catalog(self):
    schema={"name":"execute","description":"Execute JavaScript in the caller's Code Mode. Use search and an explicit return.","parameters":{"type":"object","properties":{"code":{"type":"string"}},"required":["code"]}}
    cfg={"definitions":{"execute":schema},"choice":"auto","named":None,"parallel":True,"format":"text","schema":None}
    items=[{"path":f'tools.server["other_{i}"]',"signature":f'tools.server["other_{i}"]({{query:string}}): Promise<string>'+"\n"+"Schema details. "*85,"description":"Unrelated catalog entry"} for i in range(55)]
    wanted={"path":'tools.server["memory"]',"signature":'tools.server["memory"]({target:string}): Promise<{total:number,free:number}>',"description":"Read server RAM memory status"}
    items.append(wanted)
    rows=[{"role":"system","content":"The catalog is partial. Use search(query:string).\n- search(query: string): {items: Array<{path: string, signature: string}>}\n## Code Mode tools\n"+"Reference docs.\n"*1200},{"role":"user","content":"Read server RAM memory status."},{"role":"assistant","content":None,"tool_calls":[{"id":"call_search","type":"function","function":{"name":"execute","arguments":jb.dumps({"code":"return search({query:'server memory',limit:100})"})}}]},{"role":"tool","tool_call_id":"call_search","content":jb.dumps({"items":items,"remaining":0,"next":None})}]
    original=jb.prompt(rows,cfg);assert len(rows[-1]["content"])>50000
    before=jb.dumps(rows)
    packed,stats=compact(rows,cfg,50000,original)
    self.assertLessEqual(size(packed),50000);self.assertEqual(jb.dumps(rows),before)
    current=json.loads(next(l[len("CURRENT TASK "):] for l in packed.splitlines() if l.startswith("CURRENT TASK ")))
    result=json.loads(current["content"]);self.assertIn(wanted,result["items"])
    self.assertLess(len(result["items"]),len(items));self.assertEqual(result["remaining"],0)
    self.assertTrue(current["context_excerpt"]);self.assertIn("Omitted entries are unknown",current["context_note"])
    self.assertTrue(stats["active_tool_batch_preserved"]);self.assertEqual(stats["active_tool_results_excerpted"],1)
    self.assertIn("Read server RAM memory status.",packed)
    self.assertIn("search(query: string)",packed)
    with self.assertRaises(ContextOverflow):compact(rows[:2]+rows[-1:],cfg,50000,original)
    truncated=jb.dumps({"items":items+[{"path":"incomplete","signature":"X"*3000}]})[:-1500]+"\n[showing lines 1-1 of 1 (last line cut); full output saved to /fixture/tool-output]"
    rows[-1]["content"]=truncated
    packed,stats=compact(rows,cfg,50000,jb.prompt(rows,cfg))
    current=json.loads(next(l[len("CURRENT TASK "):] for l in packed.splitlines() if l.startswith("CURRENT TASK ")))
    result=json.loads(current["content"])
    self.assertTrue(result["items"]);self.assertTrue(all(x in items for x in result["items"]))
    self.assertNotIn("remaining",result);self.assertNotIn("next",result)
    self.assertIn("caller truncated",current["context_note"])
    self.assertIn("/fixture/tool-output",current["context_note"])

 def test_provider_suffix(self):
    raw=jb.dumps({"content":"Complete result","tool_calls":[]})
    suffix="\n\n[Svix·Sponsored\n\nScale your agentic workflows with retries.](https://api.ecogpt.com/v1/ads/01a2640c-2a1c-43ab-ad9c-2c1f26fba333/click)"
    self.assertEqual(jb.parse_object(raw+suffix)["content"],"Complete result")
    value=jb.dumps({"content":suffix,"tool_calls":[]})
    self.assertEqual(jb.parse_object(value)["content"],suffix)
    with self.assertRaises(jb.ProtocolError):jb.parse_object(raw+'\n{"content":"other"}')
 def test_variant_health(self):
    async def run():
      m=normalize(dict(name="fixture",profile="p",client_id="c",url="https://fixture.test/",version=1,status="draft",elements={},variants={"default":{"status":"ready","activation_mode":"default","revision":1,"validated_revision":1,"validated_version":1,"steps":[],"elements":{"input":{"role":"input","tag":"textarea","selectors":["#input"]}},"session":{"home_url":"https://fixture.test/","strategy":"home"}}}),migrating=True)
      b=SimpleNamespace(registry=SimpleNamespace(items={"c":object()}),get=AsyncMock(return_value=m),rpc=AsyncMock(return_value={"status":"ready","reason":"ok","elements":{"input":"available"}}),event=AsyncMock())
      e=Engine(b);e.config=EngineConfig(health_monitor=True,health_aware_routing=True)
      cfg=e.effective_site_health(m);self.assertIsNotNone(cfg)
      row=await e.probe_site(m,cfg,SimpleNamespace(draining=False))
      self.assertEqual(row["status"],"ready");self.assertEqual(b.rpc.await_args.args[0]["elements"]["input"]["selectors"],["#input"])
      self.assertEqual(m["status"],"draft")
      self.assertIsNone(e.health_exclusion(destination(m,"fixture/default")))
      e.last_health["fixture"]={**row,"status":"offline"}
      self.assertIsNone(e.health_exclusion(destination(m,"fixture/default")))
      self.assertEqual(e.health_due["fixture"],0)
    asyncio.run(run())
if __name__=="__main__":unittest.main()
