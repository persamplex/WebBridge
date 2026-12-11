import unittest
from types import SimpleNamespace
from unittest.mock import patch
from webbridge import json_bridge as jb, dom_repair, repair_rules

def config(tool):
    return jb.request_config(SimpleNamespace(response_format=None,tools=[tool],tool_choice=None,
        parallel_tool_calls=True,webbridge=SimpleNamespace(json_bridge=False,repair_attempts=1)))

class SharedToolTests(unittest.TestCase):
    def test_existing_closed_contracts(self):
        for tool,good,bad in (
            (dom_repair.tool(),{"diagnosis":"fixture","name":"fixture","detector":["d0"],"clicks":["d0"]},{"clicks":["bad"]}),
            (repair_rules.tool(),{"diagnosis":"fixture","rule":{"name":"fixture","trigger":"send_failed","stage":"before_send","actions":["reload"],"max_attempts":1,"cooldown_seconds":60}},{"unknown":True}),
            (jb.strict_function_tool("inspect","Fixture",{}),{},{"unexpected":True}),
        ):
            c=config(tool); name=tool["function"]["name"]
            raw=lambda args:jb.dumps({"content":None,"tool_calls":[{"name":name,"arguments":args}]})
            self.assertEqual(jb.loads(jb.normalize_answer(raw(good),c)[0]["tool_calls"][0]["function"]["arguments"]),good)
            with self.assertRaises(jb.ProtocolError):jb.normalize_answer(raw({**good,**bad}),c)
        self.assertNotIn("required",jb.strict_function_tool("inspect","Fixture",{})["function"]["parameters"])

    def test_reuses_validator_only_within_one_response(self):
        tool=jb.strict_function_tool("fixture","Fixture",{"nonce":{"type":"string","const":"same"}},["nonce"])
        c=config(tool)
        raw=lambda nonces: jb.dumps({"content":None,"tool_calls":[{"name":"fixture","arguments":{"nonce":n}} for n in nonces]})
        with patch.object(jb,"tool_validator",wraps=jb.tool_validator) as checked:
            response=jb.normalize_answer(raw(["same"]*8),c)[0]
            self.assertEqual(len({entry["id"] for entry in response["tool_calls"]}),8)
            self.assertEqual(checked.call_count,1)
            with self.assertRaisesRegex(jb.ProtocolError,"declared const"):
                jb.normalize_answer(raw(["same","changed"]),c)
            self.assertEqual(checked.call_count,2)

if __name__=="__main__":unittest.main()
