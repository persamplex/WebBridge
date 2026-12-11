"""Typed, destination-scoped diagnosis for activation locators.

These helpers keep both diagnosis and supported menu shapes destination-scoped.
Only a reported, pre-click locator guard is recognized. Errors from in-flight
clicks, generic timeouts, menus, or unrecognized browser messages remain on
the existing recovery path.
"""
import hashlib
import json
import re

AMBIGUOUS = "activation_locator_ambiguous"
OPTION_UNAVAILABLE = "recorded_model_option_unavailable"
TERMINAL = frozenset({AMBIGUOUS,OPTION_UNAVAILABLE})
_MIN_TRACES = 3
_DETAIL = re.compile(
    r"^activate_model · step ([1-9][0-9]?)/([1-9][0-9]?) \(click\): "
    r"Action target missing or protected: Ambiguous locator(?:;|$)"
)

def activation_failure(stage, detail):
    if stage=="activation.proof_failed" and detail in (
        "recorded_model_option_not_found","recorded_model_selection_not_verified",
        "recorded_model_option_identity_unverified","recorded_model_option_not_selected",
        "conflicting_model_selection","recorded_model_closed_identity_unverified",
    ):
        return {"step":2,"total":2,"operation":"click","reason":OPTION_UNAVAILABLE}
    if stage != "workflow.failed" or not isinstance(detail,str):
        return None
    match = _DETAIL.match(detail)
    if not match:
        if detail.startswith("activate_model · step 2/2 (click): Reasoning option unavailable before click"):
            return {"step":2,"total":2,"operation":"click","reason":OPTION_UNAVAILABLE}
        return None
    step, total = map(int, match.groups())
    if not 1 <= step <= total <= 50:
        return None
    return {"step":step,"total":total,"operation":"click","reason":AMBIGUOUS}

def activation_stamp(profile, variant, failure):
    """Fingerprint the exact model-local activation workflow without copying selectors."""
    if not profile or not variant:
        return None
    record=profile.get("variants",{}).get(variant,{})
    steps=record.get("steps")
    index=failure["step"]-1
    if not isinstance(steps,list) or len(steps)!=failure["total"] or not 0<=index<len(steps):
        return None
    if not isinstance(steps[index],dict) or steps[index].get("operation")!=failure["operation"]:
        return None
    value=[profile.get("client_id"),profile.get("profile"),profile.get("name"),variant,profile.get("version"),record.get("revision"),steps]
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def repeated_activation_failure(evidence, profile, variant):
    """Require the same guarded failure on each of the latest three traces."""
    traces={}
    for event in reversed(evidence):
        trace=event.get("trace")
        if not trace:
            continue
        if trace not in traces and len(traces)>=_MIN_TRACES:
            continue
        traces.setdefault(trace,[]).append(event)
    if len(traces)<_MIN_TRACES:
        return None
    failures=[]
    for events in traces.values():
        failure=next((x.get("activation_failure") for x in events if x.get("activation_failure")),None)
        if not failure or failure.get("reason") not in TERMINAL:
            return None
        stamp=activation_stamp(profile,variant,failure)
        if not stamp or stamp!=failure.get("stamp"):
            return None
        # Co-reported generic errors on the same trace are allowed. A
        # different typed failure in these traces is not an immutable block.
        if any(x.get("code") not in ("workflow_failed","locator_missing","request_error") for x in events):
            return None
        failures.append(failure)
    if any(f != failures[0] for f in failures[1:]):
        return None
    return {**failures[0],"observations":_MIN_TRACES}

def same_activation_trace(evidence, trace, failure, prior, profile, variant, code):
    """Do not restart a quarantined repair on proven repetitions or companions."""
    if code not in ("workflow_failed","locator_missing","request_error"):
        return False
    known=failure or next((x.get("activation_failure") for x in evidence if x.get("trace")==trace and x.get("activation_failure")),None)
    if not known or known.get("reason") not in TERMINAL:
        return False
    return (activation_stamp(profile,variant,known)==known.get("stamp") and
            {k:v for k,v in prior.items() if k!="observations"}==known)

_OPTION=re.compile(r"^button[.]([a-z0-9-]+)-option(?:[.][a-z0-9-]+)*$",re.I)
BUILD_TERMINAL=frozenset({AMBIGUOUS,"unique_model_menu_not_found","exact_model_selection_not_verified"})

def model_menu_selector(option):
    target=option.get("target",{})
    if target.get("tag")!="button" or not target.get("expected_text"):
        return None
    families={m[1] for selector in target.get("selectors",[]) if (m:=_OPTION.fullmatch(selector)) and "model" in m[1].split("-")}
    return "button."+families.pop()+"-trigger[aria-expanded]" if len(families)==1 else None

def repairable_pair(steps,failure):
    return ((failure.get("step")==1 or failure.get("step")==2 and failure.get("reason")==OPTION_UNAVAILABLE) and len(steps)==2 and all(s.get("operation")=="click" for s in steps)
            and steps[0].get("target",{}).get("tag")=="button" and bool(model_menu_selector(steps[1])))

# Preserve only known, non-sensitive failure signals from the browser probe.
_PROBE_FAILURES={
    "unique_model_menu_not_found":"unique_model_menu_not_found",
    "verified_model_menu_changed":"verified_model_menu_changed",
    "recorded_model_option_not_found":"recorded_model_option_not_found",
    "model_menu_did_not_close":"model_menu_did_not_close",
    "recorded_model_selection_not_verified":"recorded_model_selection_not_verified",
    "recorded_model_option_identity_unverified":"recorded_model_option_identity_unverified",
    "recorded_model_option_not_selected":"recorded_model_option_not_selected",
    "conflicting_model_selection":"conflicting_model_selection",
    "recorded_model_closed_identity_unverified":"recorded_model_closed_identity_unverified",
    "unexpected_test_response":"unexpected_test_response",
    "Health indicator not satisfied":"required_health_indicator_not_verified",
}
def probe_failure(result, expected, checks):
    if result.get("status")!="ready":
        raw=result.get("reason")
        return _PROBE_FAILURES.get(raw,"activation_probe_failed") if isinstance(raw,str) else "activation_probe_failed"
    if result.get("answer")!=expected:return "unexpected_test_response"
    if type(result.get("stream_events")) is not int or result["stream_events"]<=0:return "synthetic_response_stream_not_verified"
    states=result.get("states")
    if not isinstance(states,dict) or any(states.get(c["selector"]) is not c["expected"] for c in checks):
        return "required_health_indicator_not_verified"
    return "activation_probe_failed"

_PROBE_STAGES=frozenset({"open_tab","find_menu","open_menu","find_option","choose_option","check_selection","check_indicators_before","prepare_composer","submit_not_clicked","confirm_submission","read_stream","check_indicators_after","check_exact_response"})
_SEND_BOUNDARIES=frozenset({"not_attempted","uncertain","confirmed"})

def probe_trace(result):
    stage=result.get("activation_stage")
    send=result.get("send_boundary")
    seen=result.get("stream_seen")
    if (isinstance(stage,str) and stage in _PROBE_STAGES and isinstance(send,str) and send in _SEND_BOUNDARIES and type(seen) is bool):
        return {"stage":stage,"send_boundary":send,"stream_seen":seen}
    return {}

def menu_proof_stamp(profile, variant):
    """Bind the certification to the destination and exact activation actions."""
    v=profile.get("variants",{}).get(variant,{})
    value=[profile.get("client_id"),profile.get("profile"),profile.get("url"),
           profile.get("version"),variant,v.get("steps"),v.get("session") or profile.get("session")]
    if v.get("activation_proof_generation")==84:value.append(84)
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def verified_menu_proof(profile,variant):
    claim=profile.get("variants",{}).get(variant,{}).get("activation_menu_proof")
    return isinstance(claim,str) and claim==menu_proof_stamp(profile,variant)

def required_menu_proof_generation(profile,variant):
    generation=profile.get("variants",{}).get(variant,{}).get("activation_proof_generation",82)
    return generation if type(generation) is int and generation in (82,83,84) else 83

def supports_menu_proof(connection,generation=82):
    try:return tuple(map(int,(getattr(connection,"extension_version","") or "").split(".")))>=(0,7,generation)
    except ValueError:return False

def ordinary_proof_failure(result):
    if not isinstance(result,dict):return "proof_no_result"
    reason=result.get("reason")
    return _PROBE_FAILURES.get(reason,"proof_not_verified") if isinstance(reason,str) else "proof_not_verified"


def scoped_detail(detail, scope):
    return detail+" ; repair_scope="+scope if scope else detail

def split_scope(detail):
    if not isinstance(detail,str):return detail,None
    original, separator,scope=detail.rpartition(" ; repair_scope=")
    return (original,scope) if separator and re.fullmatch(r"[a-f0-9]{64}",scope) else (detail,None)
