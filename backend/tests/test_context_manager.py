import unittest
from copy import deepcopy
from webbridge import json_bridge as jb
from webbridge.context_manager import compact,size,requested_tools,ContextOverflow,choose_budget

def protocol():
    return {"definitions":{
        "lookup":{"name":"lookup","description":"Find reference data.","parameters":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}},
        "large_tool":{"name":"large_tool","description":"Additional documentation. "*180,"parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}},
        "other":{"name":"other","description":"Detailed unrelated documentation. "*500,"parameters":{"type":"object","properties":{"path":{"type":"string"}}}}
    },"choice":"auto","named":None,"parallel":True,"format":"text","schema":None,"repair":1,"enabled":True}

class ContextTests(unittest.TestCase):
    def setUp(self):
        self.messages=[{"role":"system","content":"Follow the caller's instructions.\n"+("Detailed system documentation.\n"*900)},{"role":"user","content":"My alias is Nila-731."},{"role":"assistant","content":"Understood."},{"role":"user","content":"What is my alias?"}]
        self.cfg=protocol()
        self.original=jb.prompt(self.messages,self.cfg)
    def test_full_and_compact(self):
        before=deepcopy((self.messages,self.cfg))
        full,stats=compact(self.messages,self.cfg,200000,self.original)
        self.assertEqual(full,self.original)
        self.assertEqual(stats["mode"],"full")
        packed,stats=compact(self.messages,self.cfg,12000,self.original)
        self.assertLessEqual(size(packed),12000)
        self.assertIn("Nila-731",packed)
        self.assertIn("What is my alias?",packed)
        self.assertGreater(stats["instruction_excerpts"],0)
        self.assertGreater(stats["tools_deferred"],0)
        self.assertEqual((self.messages,self.cfg),before)
        for name in stats["available_tools"]:self.assertIn(jb.dumps(self.cfg["definitions"][name]),packed)
    def test_hydration_and_repair(self):
        packed,stats=compact(self.messages,self.cfg,12000,self.original,required_tools={"large_tool"})
        self.assertIn("large_tool",stats["available_tools"])
        self.assertIn(jb.dumps(self.cfg["definitions"]["large_tool"]),packed)
        repaired,stats=compact(self.messages,self.cfg,12000,self.original,required_tools={"lookup"},repair_reason="Tool lookup missing id",published="Existing prefix")
        self.assertIn("Existing prefix",repaired)
        self.assertIn("Nila-731",repaired)
        self.assertLessEqual(size(repaired),12000)
        self.assertIn(jb.dumps(self.cfg["definitions"]["lookup"]),repaired)
    def test_request_validation(self):
        self.assertEqual(requested_tools('{"content":null,"tool_calls":[],"context_request":{"tools":["lookup"]}}',self.cfg),["lookup"])
        self.assertIsNone(requested_tools('{"content":"hi","tool_calls":[]}',self.cfg))
        for raw in ('{"content":"hi","context_request":{"tools":["lookup"]}}','{"context_request":{"tools":["unknown"]}}'):
            with self.assertRaises(jb.ProtocolError):requested_tools(raw,self.cfg)
    def test_overflow(self):
        rows=[{"role":"user","content":"A"*20000}]
        with self.assertRaises(ContextOverflow):compact(rows,None,12000,"A"*20000)
        self.assertEqual(size("😀"),2)
    def test_budget_config(self):
        cfg={"dynamic_context":True,"context_default_budget":32000,"context_budgets":{"a":12000,"b":0}}
        self.assertEqual(choose_budget(cfg,"a/x","a"),12000)
        self.assertEqual(choose_budget(cfg,"b","b"),0)
        self.assertEqual(choose_budget(cfg,"c","c"),32000)
        self.assertEqual(choose_budget({**cfg,"dynamic_context":False},"a","a"),0)
    def test_plain(self):
        packed,stats=compact(self.messages,None,5000,jb.transcript_prompt(self.messages))
        self.assertIn("Nila-731",packed)
        self.assertLessEqual(size(packed),5000)
        self.assertNotIn("context_request",packed)
if __name__=="__main__":unittest.main()
