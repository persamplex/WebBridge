import json
import unittest
from types import SimpleNamespace
from webbridge import json_bridge as jb
from webbridge.execution_core import UNCERTAIN, delivery_decision, readback_metric


class DeliveryShadowTests(unittest.TestCase):
    def test_only_proven_unsent_can_enter_pre_send_repair(self):
        for state in UNCERTAIN:
            with self.subTest(state=state):
                row={"state":state,"possibly_sent":False}
                self.assertEqual(delivery_decision("failure",row,proved_unsent=True)["action"],"hold")
                self.assertEqual(delivery_decision("failure",row,has_turn_evidence=True,can_readback=True)["action"],"readback_only")
        self.assertEqual(delivery_decision("failure")["reason"],"submission_unknown")
        self.assertEqual(delivery_decision("failure",{"state":"PREPARE_FAILED"})["action"],"pre_send_only")
        self.assertEqual(delivery_decision("failure",{"state":"READY_TO_SEND","possibly_sent":True})["action"],"hold")

    def test_manual_overrides_and_independent_repair_is_proposal_only(self):
        row={"state":"RECOVERING","possibly_sent":True}
        self.assertEqual(delivery_decision("failure",row,manual=True,can_readback=True,has_turn_evidence=True),{"action":"hold","reason":"manual_hold"})
        self.assertEqual(delivery_decision("repair"),{"action":"hold","reason":"repair_unverified"})
        self.assertEqual(delivery_decision("repair",repair_ready=True),{"action":"propose_only","reason":"repair_verified"})

    def test_validation_is_not_submission_and_protocol_correction_is_bounded(self):
        public={"name":"probe","strict":True,"parameters":{"type":"object","properties":{"nonce":{"type":"string","const":"known"}},"required":["nonce"],"additionalProperties":False}}
        cfg=jb.request_config(SimpleNamespace(response_format=None,tools=[{"type":"function","function":public}],
                tool_choice={"type":"function","function":{"name":"probe"}},parallel_tool_calls=False,
                webbridge=SimpleNamespace(json_bridge=True,repair_attempts=1)))
        packet=lambda nonce:json.dumps({"content":None,"tool_calls":[{"function":{"name":"probe","arguments":{"nonce":nonce}}}]})
        self.assertEqual(delivery_decision("extracted")["action"],"validate")
        with self.assertRaises(jb.ProtocolError):jb.normalize_answer(packet("wrong"),cfg)
        self.assertEqual(delivery_decision("protocol_rejected",can_correct=True)["action"],"correct_new_turn")
        self.assertEqual(delivery_decision("protocol_rejected",can_correct=False)["action"],"hold")
        self.assertTrue(jb.normalize_answer(packet("known"),cfg)[0]["tool_calls"])
        self.assertEqual(delivery_decision("protocol_validated")["action"],"offer")

    def test_metric_accepts_bounded_numbers_and_drops_raw_fields(self):
        data={"reason":"verified","elapsed_ms":2000,"polls":2,"snapshot_reads":3,"cache_hits":1,"prompt":"private"}
        self.assertNotIn("prompt",readback_metric(data))
        for bad in ({"reason":"unknown"}, {"reason":[]}, {"polls":True}, {"snapshot_reads":-1}, {"cache_hits":300001}):
            self.assertIsNone(readback_metric({**data,**bad}))


if __name__=="__main__":
    unittest.main()
