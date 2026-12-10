import json
import unittest
from types import SimpleNamespace
from webbridge import json_bridge as jb

class ProtocolTests(unittest.TestCase):
    def config(self,tools=None,choice=None,fmt=None,parallel=True):
        return jb.request_config(SimpleNamespace(response_format=fmt,tools=tools,tool_choice=choice,parallel_tool_calls=parallel,webbridge=SimpleNamespace(json_bridge=False,repair_attempts=1)))

    def test_text_default(self):
        c=self.config()
        self.assertFalse(c["enabled"])
        self.assertEqual(jb.normalize_answer("سلام",c)[0]["content"],"سلام")

    def test_fenced_and_trailing_comma(self):
        c=self.config(fmt={"type":"json_object"})
        result,_=jb.normalize_answer('Here is JSON:\n```json\n{"name":"سام","n":2,}\n```',c)
        self.assertEqual(json.loads(result["content"]),{"name":"سام","n":2})

    def test_tool_calls(self):
        tools=[{"type":"function","function":{"name":"lookup","strict":True,"parameters":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"],"additionalProperties":False}}}]
        c=self.config(tools,{"type":"function","function":{"name":"lookup"}})
        result,_=jb.normalize_answer('{"content":null,"tool_calls":[{"function":{"name":"lookup","arguments":{"id":7}}}]}',c)
        self.assertEqual(result["finish_reason"],"tool_calls")
        self.assertEqual(json.loads(result["tool_calls"][0]["function"]["arguments"]),{"id":7})
        self.assertTrue(result["tool_calls"][0]["id"].startswith("call_"))
        for raw in ['{"content":"hello"}','{"tool_calls":[{"name":"unknown","arguments":{}}]}','{"tool_calls":[{"name":"lookup","arguments":{"id":"seven"}}]}']:
            with self.assertRaises(jb.ProtocolError):jb.normalize_answer(raw,c)
        self.assertEqual(jb.normalize_answer('{"content":null,"refusal":"Cannot help"}',c)[0]["refusal"],"Cannot help")

    def test_universal_tool_validation(self):
        schema={"type":"object","properties":{"agent":{"type":"string"},"prompt":{"type":"string"}},"required":["agent","prompt"],"additionalProperties":False}
        c=self.config([{"type":"function","function":{"name":"subagent","parameters":schema}}])
        def answer(args):return json.dumps({"content":None,"tool_calls":[{"name":"subagent","arguments":args}]})
        with self.assertRaisesRegex(jb.ProtocolError,"missing required field.*agent"):
            jb.normalize_answer(answer({"subagent_type":"general","prompt":"test"}),c)
        with self.assertRaisesRegex(jb.ProtocolError,"expected type"):
            jb.normalize_answer(answer({"agent":1,"prompt":"test"}),c)
        with self.assertRaisesRegex(jb.ProtocolError,"unexpected field"):
            jb.normalize_answer(answer({"agent":"general","prompt":"test","extra":True}),c)
        result,_=jb.normalize_answer(answer({"agent":"general","prompt":"test"}),c)
        self.assertEqual(result["finish_reason"],"tool_calls")
        c["definitions"]["subagent"]["parameters"]["additionalProperties"]=True
        jb.normalize_answer(answer({"agent":"general","prompt":"test","extra":True}),c)
        self.assertIn('"name":"subagent"',jb.corrective_prompt(c,"Tool subagent arguments at $: missing required field: agent","Fix",1))
    def test_schema_references(self):
        schema={"type":"object","properties":{"items":{"type":"array","items":{"$ref":"#/$defs/item"}}},"required":["items"],"$defs":{"item":{"type":"integer"}}}
        jb.validate_tool_arguments("example",{"items":[1,2]},schema)
        with self.assertRaisesRegex(jb.ProtocolError,"expected type"):
            jb.validate_tool_arguments("example",{"items":["bad"]},schema)
        with self.assertRaisesRegex(jb.ProtocolError,"unresolved schema reference"):
            jb.validate_tool_arguments("example",{},{"$ref":"https://example.invalid/schema"})

    def test_schema(self):
        c=self.config(fmt={"type":"json_schema","json_schema":{"name":"test","schema":{"type":"object","properties":{"count":{"type":"integer"}},"required":["count"],"additionalProperties":False}}})
        self.assertEqual(json.loads(jb.normalize_answer('{"count":3}',c)[0]["content"]),{"count":3})
        with self.assertRaises(jb.ProtocolError):jb.normalize_answer('{"count":"three"}',c)
        with self.assertRaises(jb.ProtocolError):jb.parse_object('{"a":1,"a":2}')

    def test_tool_discovery_policy(self):
        tools=[{"type":"function","function":{"name":"execute","parameters":{"type":"object"}}}]
        rows=[{"role":"user","content":"List MCP servers"}]
        for continuation in (False, True):
            prompt=jb.prompt(rows,self.config(tools),continuation=continuation)
            self.assertIn(jb.TOOL_DISCOVERY_POLICY,prompt)
            self.assertIn('"name":"execute"',prompt)
        self.assertNotIn(jb.TOOL_DISCOVERY_POLICY,jb.prompt(rows,self.config(tools,"none")))
        self.assertNotIn(jb.TOOL_DISCOVERY_POLICY,jb.prompt(rows,self.config()))

    def test_context_priority_and_exact_history(self):
        rows=[{"role":"system","content":"setup "*4000},{"role":"user","content":"My alias is Nila-731."},{"role":"assistant","content":"Noted."},{"role":"user","content":"What is my alias?"}]
        tools=[{"type":"function","function":{"name":"lookup","description":"documentation "*3000,"parameters":{"type":"object"}}}]
        for c in (self.config(tools),dict(self.config(tools),compat=True)):
            prompt=jb.prompt(rows,c)
            self.assertIn("Nila-731",prompt[:12000])
            self.assertIn("What is my alias?",prompt[:12000])
            self.assertLess(prompt.index("Nila-731"),prompt.index("setup "*100))
            self.assertIn(jb.dumps({"turn":1,**rows[0]}),prompt)
            self.assertIn(jb.dumps(tools[0]["function"]),prompt)
            self.assertIn(jb.dumps({"turn":3,**rows[2]}),prompt)
        plain=jb.transcript_prompt(rows)
        self.assertIn("Nila-731",plain[:12000])
        self.assertIn(jb.dumps({"turn":1,**rows[0]}),plain)

    def test_tool_history(self):
        rows=jb.normalize_messages([{"role":"assistant","content":None,"tool_calls":[{"id":"call_a","type":"function","function":{"name":"lookup","arguments":"{}"}}]},{"role":"tool","tool_call_id":"call_a","content":"result"}])
        self.assertEqual(rows[-1]["tool_call_id"],"call_a")
        self.assertIn("call_a",jb.prompt(rows,self.config()))

if __name__=="__main__":unittest.main()
