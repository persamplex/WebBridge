"""Request-local correlation, without retaining prompts or credentials."""
from contextvars import ContextVar
from .topology import identities
from .providers import split_model

trace_context=ContextVar("webbridge_trace",default=None)
def context_for(trace_id,model):
    variant=split_model(model.get("destination_id",model["name"]))[1]
    ids=identities(model,variant)
    return {"trace_id":trace_id,**{k:ids[k] for k in ("device_id","website_id","profile_id","model_id")}}
def event_context(request_id):
    return trace_context.get() or {"trace_id":request_id}
