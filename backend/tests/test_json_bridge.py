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

    def test_tool_history(self):
        rows=jb.normalize_messages([{"role":"assistant","content":None,"tool_calls":[{"id":"call_a","type":"function","function":{"name":"lookup","arguments":"{}"}}]},{"role":"tool","tool_call_id":"call_a","content":"result"}])
        self.assertEqual(rows[-1]["tool_call_id"],"call_a")
        self.assertIn("call_a",jb.prompt(rows,self.config()))

if __name__=="__main__":unittest.main()
