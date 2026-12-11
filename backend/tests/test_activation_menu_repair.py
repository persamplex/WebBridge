
import asyncio
from copy import deepcopy
from types import SimpleNamespace
import pytest
from webbridge import activation_repair as ar
from webbridge.auto_repair import AutoRepair

def locator(role,selector,label=None):
    return {"role":role,"tag":"button","selectors":[selector],"phase":"any","expected_text":label}

@pytest.mark.parametrize("final_check,states",[
    ("ready",["Diagnosing","Validating","Validating","Repairing","Validating","Recovered"]),
    ("failed",["Diagnosing","Validating","Validating","Repairing","Validating","Rolled Back"]),
    ("preflight_failed",["Diagnosing","Validating","Human Action Needed"]),
    ("unstable",["Diagnosing","Validating","Validating","Human Action Needed"]),
])
def test_model_repair_changes_one_click_only_and_rolls_back(final_check,states):
    async def run():
        steps=[
            {"operation":"click","target":locator("action","button.shared"),"click_x":0.4,"click_y":0.5},
            {"operation":"click","target":locator("action_option","button.ai-model-option","Example Lite")},
        ]
        original={"name":"fixture","version":1,"session":{"strategy":"home"},"variants":{
            "lite":{"status":"ready","revision":4,"validated_revision":4,"validated_version":1,
                    "steps":deepcopy(steps),"elements":{"response":{"selectors":["#same"]}}}}}
        current=original
        writes=[];timeline=[];calls=[];cleared=[]
        async def get(_):return current
        async def save(p,*,expected):
            nonlocal current
            assert current==expected
            current=p;writes.append(deepcopy(p))
        async def available(p,v,*,model_only):
            assert p==current and v=="lite" and model_only
            cleared.append(v)
        bridge=SimpleNamespace(get=get,save=save,policies=SimpleNamespace(revision=7),
                               locks={"fixture":asyncio.Lock()},smart=SimpleNamespace(clear_availability=available))
        repair=AutoRepair(bridge);repair.config["enabled"]=True
        row={"activation_failure":{"step":1}}
        async def target(_):return current,"lite"
        async def transition(r,state,reason,**kw):
            timeline.append(state);r.update(status=state,reason=reason,**kw)
        async def blocked(p,v):return False
        async def verify(p,v,*,activation_mode):
            calls.append(activation_mode)
            if activation_mode=="discover":
                assert p==original
                return {"status":"observed","candidate":locator("action","button.ai-model-trigger[aria-expanded]")}
            fixed=p["variants"][v]
            assert fixed["steps"][1]==steps[1] and "click_x" not in fixed["steps"][0]
            assert fixed["steps"][0]["target"]["selectors"]==["button.ai-model-trigger[aria-expanded]"]
            assert fixed["elements"]==original["variants"][v]["elements"]
            if len(calls)<=3:assert not writes
            if final_check=="preflight_failed" or final_check=="failed" and len(calls)==4 or final_check=="unstable" and len(calls)==3:
                return {"status":"failed","reason":"response_not_verified"}
            return {"status":"ready","expected":f"MODEL-CAFE123{len(calls)}","stream_events":2}
        repair.verify=verify;repair.transition=transition;repair.mapping_busy=blocked;repair.target=target
        await repair.repair_activation(row,original,"lite")
        assert timeline==states
        assert calls==(["discover","verify"] if final_check=="preflight_failed" else ["discover","verify","verify"] if final_check=="unstable" else ["discover","verify","verify","verify"])
        assert len(writes)=={"preflight_failed":0,"unstable":0,"failed":2,"ready":1}[final_check]
        if final_check=="failed":
            restored=current["variants"]["lite"]
            assert restored["steps"]==steps and restored["revision"]==restored["validated_revision"]==6
        assert cleared==(["lite"] if final_check=="ready" else [])
    asyncio.run(run())

def test_unsupported_family_and_position_are_not_a_selector():
    option={"operation":"click","target":locator("action_option","button:nth-child(2)","Example Lite")}
    assert ar.model_menu_selector(option) is None
    option["target"]["selectors"]=["button.ai-model-option","button.second-model-option"]
    assert ar.model_menu_selector(option) is None
    option["target"]["selectors"]=["button.ai-model-option.red"]
    assert ar.model_menu_selector(option)=="button.ai-model-trigger[aria-expanded]"
    assert not ar.repairable_pair([{"operation":"click","target":locator("action","button.shared")},option],{"step":2})

def test_preserve_typed_failure_without_raw_browser_text():
    checks=[{"selector":"#private-config","expected":True}]
    assert ar.probe_failure({"status":"failed","reason":"recorded_model_selection_not_verified"},"X",checks)=="recorded_model_selection_not_verified"
    assert ar.probe_failure({"status":"failed","reason":"some private raw DOM"},"X",checks)=="activation_probe_failed"
    assert ar.probe_failure({"status":"failed","reason":{"raw":"anything"}},"X",checks)=="activation_probe_failed"
    assert ar.probe_failure({"status":"ready","answer":"X","stream_events":0},"X",checks)=="synthetic_response_stream_not_verified"
    assert ar.probe_failure({"status":"ready","answer":"X","stream_events":2,"states":{}},"X",checks)=="required_health_indicator_not_verified"

def test_only_exact_restoration_reuses_earlier_activation_evidence():
    from webbridge.auto_repair import digest
    steps=[{"operation":"click","target":locator("action","button.shared")},{"operation":"click","target":locator("action_option","button.ai-model-option","Example Lite")}]
    prior={"revision":4,"validated_revision":4,"status":"ready","steps":steps}
    earlier={"name":"fixture","version":1,"variants":{"lite":prior}}
    now=deepcopy(earlier);now["variants"]["lite"].update(revision=6,validated_revision=6)
    evidence={"step":1,"total":2,"operation":"click","reason":ar.AMBIGUOUS}
    evidence["stamp"]=ar.activation_stamp(earlier,"lite",evidence)
    row={"evidence":[{"trace":str(i),"code":"workflow_failed","activation_failure":evidence} for i in range(3)],
         "previous_changes":[{"status":"Rolled Back","change":{"kind":"activation_locator","before":prior,"before_hash":digest(earlier),"after":{"revision":5}}}]}
    repair=AutoRepair(SimpleNamespace())
    rebuilt=repair.restored_activation_evidence(row,now,"lite")
    assert rebuilt["stamp"]==ar.activation_stamp(now,"lite",evidence)
    edited=deepcopy(now);edited["variants"]["lite"]["steps"][0]["target"]["selectors"]=["button.other"]
    assert repair.restored_activation_evidence(row,edited,"lite") is None
    edited=deepcopy(now);edited["elements"]={"send":{"selectors":["#new"]}}
    assert repair.restored_activation_evidence(row,edited,"lite") is None

def test_probe_trace_accepts_only_small_typed_status():
    assert ar.probe_trace({"activation_stage":"confirm_submission","send_boundary":"uncertain","stream_seen":False,"raw":"private DOM"})=={
        "stage":"confirm_submission","send_boundary":"uncertain","stream_seen":False}
    assert ar.probe_trace({"activation_stage":"private DOM","send_boundary":"uncertain","stream_seen":True})=={}

def test_activation_certification_survives_unrelated_validation_but_not_action_change():
    p={"client_id":"c","profile":"p","url":"https://demo.invalid/","version":4,"variants":{"lite":{
        "steps":[{"operation":"click","target":locator("action","button.ai-model-trigger[aria-expanded]")}],
        "validation":[{"source":"isolated_activation_selection"}],"revision":1}}}
    v=p["variants"]["lite"]
    v["activation_menu_proof"]=ar.menu_proof_stamp(p,"lite")
    assert ar.verified_menu_proof(p,"lite")
    v.update(validation=[{"source":"isolated_auto_repair"}],revision=2)
    assert ar.verified_menu_proof(p,"lite")
    v["steps"][0]["target"]["selectors"]=["button.other"]
    assert not ar.verified_menu_proof(p,"lite")
    assert not ar.verified_menu_proof(p,"unknown")

def test_actual_rpc_connection_rejects_stale_or_downgraded_verified_workflow():
    from fastapi import HTTPException
    from webbridge.automation import Bridge
    async def run():
        newer=SimpleNamespace(extension_version="0.7.82")
        older=SimpleNamespace(extension_version="0.7.81")
        ctx=SimpleNamespace(registry=SimpleNamespace(items={"id":older}))
        model={"client_id":"id","name":"fixture"}
        with pytest.raises(HTTPException,match="connection changed"):
            await Bridge.rpc(ctx,model,"chat",{"_bound_activation_connection":newer})
        with pytest.raises(HTTPException,match="Extension update required"):
            await Bridge.rpc(ctx,model,"workflow",{"verified_model_menu":True})
    asyncio.run(run())

def test_new_menu_certificate_requires_new_client_but_preserves_82_default():
    p={"variants":{"old":{},"new":{"activation_proof_generation":83},"corrupt":{"activation_proof_generation":True}}}
    assert ar.required_menu_proof_generation(p,"old")==82
    assert ar.required_menu_proof_generation(p,"new")==83
    assert ar.required_menu_proof_generation(p,"corrupt")==83
    older=SimpleNamespace(extension_version="0.7.82")
    newer=SimpleNamespace(extension_version="0.7.83")
    assert ar.supports_menu_proof(older,ar.required_menu_proof_generation(p,"old"))
    assert not ar.supports_menu_proof(older,ar.required_menu_proof_generation(p,"new"))
    assert ar.supports_menu_proof(newer,ar.required_menu_proof_generation(p,"new"))
