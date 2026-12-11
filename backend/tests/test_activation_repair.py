"""Typed activation diagnostics must not invent or apply a locator."""
import asyncio
from types import SimpleNamespace
from webbridge import activation_repair as ar

DETAIL="activate_model · step 1/2 (click): Action target missing or protected: Ambiguous locator; capture a more specific element"

def profile(revision=1):
 return {"name":"demo","url":"https://example.test/","client_id":"test","profile":"demo","version":2,
         "variants":{"v":{"revision":revision,"steps":[{"operation":"click","target":{"selectors":["#duplicate"]}},{"operation":"click"}]}}}

def events(prof,count=3):
 f=ar.activation_failure("workflow.failed",DETAIL)
 f["stamp"]=ar.activation_stamp(prof,"v",f)
 return [{"trace":str(i),"code":"workflow_failed","activation_failure":f.copy()} for i in range(count)]

def test_parses_only_precise_guarded_locator_failure():
 assert ar.activation_failure("workflow.failed",DETAIL)=={"step":1,"total":2,"operation":"click","reason":"activation_locator_ambiguous"}
 for stage,detail in [
     ("chat.failed",DETAIL),("repair.internal.workflow.failed",DETAIL),
     ("workflow.failed",DETAIL.replace("activate_model","new_chat")),
     ("workflow.failed",DETAIL.replace("1/2","3/2")),
     ("workflow.failed",DETAIL.replace("(click)","(choose)")),
     ("workflow.failed","activate_model · step 1/2 (click): Action interrupted; click outcome uncertain. No retry performed."),
     ("workflow.failed","activate_model · step 1/2 (click): Reasoning option unavailable before click; verify recorded Home/In-chat locator"),
 ]:
  assert ar.activation_failure(stage,detail) is None

def test_independent_current_evidence_required():
 p=profile(); e=events(p)
 assert not ar.repeated_activation_failure(e[:2],p,"v")
 assert not ar.repeated_activation_failure(e[:1]*3,p,"v")
 assert not ar.repeated_activation_failure(e,profile(2),"v")
 assert not ar.repeated_activation_failure(e+[{"trace":"4","code":"response_missing"}],p,"v")
 assert ar.repeated_activation_failure(e,p,"v")["observations"]==3
 assert ar.repeated_activation_failure(e+[{"trace":"2","code":"request_error"}],p,"v")["step"]==1

def test_same_failure_does_not_restart_but_changed_evidence_can():
 p=profile(); e=events(p)
 prior=ar.repeated_activation_failure(e,p,"v")
 assert ar.same_activation_trace(e,"2",None,prior,p,"v","request_error")
 assert not ar.same_activation_trace(e,"new",None,prior,p,"v","workflow_failed")
 assert not ar.same_activation_trace(e,"2",None,prior,profile(2),"v","request_error")
 assert not ar.same_activation_trace(e,"2",None,prior,p,"v","response_missing")

def test_automatic_guard_spares_agent_calls_and_never_mutates_profile():
 from webbridge import auto_repair
 from webbridge.topology import identities
 p=profile(); e=events(p)
 row={"count":3,"evidence":e,"status":"Queued","scope":"model","created":0}
 async def target(row):return p,"v"
 async def transition(row,state,reason):
  row.update(status=state,reason=reason)
  return row
 async def inventory():
  raise AssertionError("known activation ambiguity must not start another planner/probe")
 b=SimpleNamespace(registry=SimpleNamespace(items={"test":object()}),
                  smart=SimpleNamespace(rule_jobs={identities(p,"v")["model_id"]:{"status":"success","finished_at":1}}), locks={"demo":SimpleNamespace(locked=lambda:False)},
                  policies=SimpleNamespace(effective=lambda *_:{"effective":{"autonomous":{"enabled":True}}},revision=1))
 s=SimpleNamespace(target=target,transition=transition,b=b,config={"enabled":True,"optimization":True},inventory=inventory,repair_activation=lambda row,p,v:auto_repair.AutoRepair.repair_activation(s,row,p,v))
 before=profile()
 asyncio.run(auto_repair.AutoRepair.process(s,row))
 assert row["status"]=="Human Action Needed"
 assert row["reason"]==ar.AMBIGUOUS
 assert row["activation_failure"]["step"]==1
 assert "change" not in row and p==before
