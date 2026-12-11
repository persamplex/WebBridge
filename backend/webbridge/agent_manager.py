"""Opt-in MCP agent orchestration; server configuration is administrator-owned."""
import asyncio
import json
import os
import re
import urllib.request
from pathlib import Path
from fastapi import HTTPException

def configuration():
    path=Path(os.environ.get("WEBBRIDGE_AGENT_CONFIG", "/data/agents.json"))
    return json.loads(path.read_text()) if path.exists() else json.loads(os.environ.get("WEBBRIDGE_AGENTS", "{}"))

class MCP:
    def __init__(self, config):
        self.config=config
        self.session=None
        self.counter=0
    async def rpc(self, method, params=None, notification=False):
        self.counter+=1
        body={"jsonrpc":"2.0","method":method,"params":params or {}}
        if not notification: body["id"]=self.counter
        def send():
            headers={"Content-Type":"application/json","Accept":"application/json, text/event-stream","MCP-Protocol-Version":"2025-03-26"}
            if self.config.get("token"):headers["Authorization"]="Bearer "+self.config["token"]
            if self.session:headers["Mcp-Session-Id"]=self.session
            req=urllib.request.Request(self.config["url"],json.dumps(body).encode(),headers)
            with urllib.request.urlopen(req,timeout=60) as response:
                self.session=response.headers.get("Mcp-Session-Id") or self.session
                raw=response.read(262145)
                if len(raw)>262144:raise ValueError("MCP response too large")
                if notification:return {}
                if "text/event-stream" in response.headers.get("Content-Type",""):
                    rows=[json.loads(line[6:]) for line in raw.decode().splitlines() if line.startswith("data: ")]
                    result=next(x for x in rows if x.get("id")==body["id"])
                else:result=json.loads(raw)
                if "error" in result:raise ValueError("MCP RPC failed")
                return result["result"]
        return await asyncio.to_thread(send)
    async def discover(self):
        await self.rpc("initialize",{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"WebBridge","version":"1"}})
        await self.rpc("notifications/initialized",notification=True)
        tools=[]; cursor=None
        for _ in range(10):
            page=await self.rpc("tools/list",{"cursor":cursor} if cursor else {})
            tools.extend(page.get("tools",[]))
            cursor=page.get("nextCursor")
            if not cursor:break
        return tools

async def run_agent(name, payload, complete, activity):
    config=configuration().get(name)
    if not config:raise HTTPException(404,"Agent not configured")
    if payload.model!=config["model"]:raise HTTPException(403,"Agent model mismatch")
    if payload.tools:raise HTTPException(422,"Managed agents do not accept client tool definitions")
    mcp=MCP(config)
    await activity("discovering",None,"Discovering available tools")
    tools=await mcp.discover()
    allowed=set(config.get("allowed_tools",[]))
    registry={}
    for tool in tools:
        original=tool["name"]
        if original not in allowed:continue
        alias=re.sub(r"[^a-zA-Z0-9_-]","_",original)[:64]
        if not alias or alias in registry:raise HTTPException(422,"Tool name collision")
        registry[alias]=tool
    if not registry:raise HTTPException(503,"No permitted MCP tools available")
    messages=[{"role":"system","content":config.get("prompt","Use available tools when needed.")}]+payload.messages
    definitions=[{"type":"function","function":{"name":alias,"description":tool.get("description","")[:2000],"parameters":tool.get("inputSchema",{"type":"object"})}} for alias,tool in registry.items()]
    await activity("ready",None,f"{len(registry)} permitted tools available")
    limit=min(20,max(1,int(config.get("max_calls",20))))
    count=0
    while True:
        request=payload.model_copy(update={"messages":messages,"tools":definitions,"tool_choice":"auto" if count<limit else "none","stream":False})
        result=await complete(request)
        message=result["choices"][0]["message"]
        calls=message.get("tool_calls") or []
        if not calls:return result
        messages.append({"role":"assistant","content":message.get("content"),"tool_calls":calls})
        for call in calls:
            alias=call["function"]["name"]
            if alias not in registry or count>=limit:raise HTTPException(422,"Tool not permitted or call limit reached")
            original=registry[alias]["name"]
            count+=1
            await activity("running",original,"Executing "+original)
            try:
                args=json.loads(call["function"]["arguments"])
                if not isinstance(args,dict):raise ValueError("Invalid arguments")
                value=await mcp.rpc("tools/call",{"name":original,"arguments":args})
                status="error" if value.get("isError") else "completed"
            except Exception:
                value={"isError":True,"content":[{"type":"text","text":"Tool execution failed"}]}
                status="error"
            await activity(status,original,("Finished " if status=="completed" else "Failed ")+original)
            messages.append({"role":"tool","tool_call_id":call["id"],"content":json.dumps(value,ensure_ascii=False)[:12000]})

def validate_config(name, payload):
    from urllib.parse import urlsplit
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}",name):raise HTTPException(422,"Invalid agent name")
    url=str(payload.get("url",""))
    u=urlsplit(url)
    if u.scheme not in ("https","http") or not u.hostname or u.username or u.password:raise HTTPException(422,"Invalid MCP URL")
    tools=payload.get("allowed_tools",[])
    if not isinstance(tools,list) or len(tools)>128 or not all(isinstance(x,str) and len(x)<=256 for x in tools):raise HTTPException(422,"Invalid tools")
    return {"url":url,"model":str(payload.get("model",""))[:128],"prompt":str(payload.get("prompt",""))[:16000],"token":str(payload.get("token",""))[:4096],"allowed_tools":tools,"max_calls":min(20,max(1,int(payload.get("max_calls",20))))}

def save_configuration(configs):
    path=Path(os.environ.get("WEBBRIDGE_AGENT_CONFIG","/data/agents.json"))
    import tempfile
    fd,tmp=tempfile.mkstemp(dir=path.parent)
    with os.fdopen(fd,"w") as f:json.dump(configs,f,ensure_ascii=False)
    os.replace(tmp,path)

DEFAULT_INSTRUCTIONS = ("Act on the caller's task using only authorized declared tools and actual returned evidence.")

def mode_settings():
    path=Path("/data/agent-mode.json")
    defaults={"enabled":False,"compatibility":False,"instructions":DEFAULT_CUSTOM_INSTRUCTIONS,"activity_summaries":True,"dynamic_context":True,"context_default_budget":0,"context_budgets":{},"auto_repair":True,"repair_attempts":2,"repair_instructions":DEFAULT_REPAIR_INSTRUCTIONS}
    if not path.exists():return defaults
    config={**defaults,**json.loads(path.read_text())}
    # Migrate only byte-for-byte shipped defaults, not user customizations.
    if config["instructions"]==LEGACY_CUSTOM_INSTRUCTIONS:config["instructions"]=DEFAULT_CUSTOM_INSTRUCTIONS
    if config["repair_instructions"]==LEGACY_REPAIR_INSTRUCTIONS:config["repair_instructions"]=DEFAULT_REPAIR_INSTRUCTIONS
    return config

def save_mode(payload):
    if not isinstance(payload.get("enabled"),bool) or not isinstance(payload.get("instructions"),str) or len(payload["instructions"])>16000:
        raise HTTPException(422,"Invalid agent mode settings")
    old=mode_settings()
    compatibility=payload.get("compatibility",old["compatibility"])
    if not isinstance(compatibility,bool):raise HTTPException(422,"Invalid compatibility setting")
    if compatibility and not old["compatibility"] and payload.get("confirm") is not True:raise HTTPException(409,"Explicit compatibility approval required")
    activity=payload.get("activity_summaries",old["activity_summaries"])
    if type(activity) is not bool:raise HTTPException(422,"Invalid activity summary setting")
    dynamic=payload.get("dynamic_context",old["dynamic_context"])
    default_budget=payload.get("context_default_budget",old["context_default_budget"])
    budgets=payload.get("context_budgets",old["context_budgets"])
    def valid_budget(x):return type(x) is int and (x==0 or 2048<=x<=200000)
    if type(dynamic) is not bool or not valid_budget(default_budget) or not isinstance(budgets,dict) or len(budgets)>256 or not all(isinstance(k,str) and 1<=len(k)<=160 and valid_budget(v) for k,v in budgets.items()):
        raise HTTPException(422,"Invalid context budget; use 0 (unlimited) or 2048–200000 characters")
    auto_repair=payload.get("auto_repair",old["auto_repair"])
    attempts=payload.get("repair_attempts",old["repair_attempts"])
    instructions=payload.get("repair_instructions",old["repair_instructions"])
    if type(auto_repair) is not bool or type(attempts) is not int or not 1<=attempts<=3 or not isinstance(instructions,str) or len(instructions)>8000:
        raise HTTPException(422,"Invalid automatic repair settings")
    cfg={"enabled":payload["enabled"],"instructions":payload["instructions"],"compatibility":compatibility,"activity_summaries":activity,"dynamic_context":dynamic,"context_default_budget":default_budget,"context_budgets":budgets,"auto_repair":auto_repair,"repair_attempts":attempts,"repair_instructions":instructions}
    import tempfile
    fd,tmp=tempfile.mkstemp(dir="/data")
    with os.fdopen(fd,"w") as f:json.dump(cfg,f,ensure_ascii=False)
    os.replace(tmp,"/data/agent-mode.json")
    return cfg

LEGACY_CUSTOM_INSTRUCTIONS = """You are the intermediate orchestration layer for WebBridge.
- Understand the user's objective and inspect the actual tool definitions and schemas supplied by the client.
- For external actions or information, prefer relevant available tools over speculation. Use discovery or execute only when explicitly available.
- Return valid tool calls with complete arguments; never invent tools, permissions, results, or successful actions.
- Continue from actual tool results, recover from correctable errors, and avoid redundant calls.
- Keep user-facing content concise and streamable. Report only verified progress and genuine blockers.
- Respect the caller's tool choice, response format, authorization boundaries, and original task."""


LEGACY_REPAIR_INSTRUCTIONS = """Correct the rejected response to the original task, not this notification.
Follow the gateway response format exactly. For a single-string tool, use its literal wb-tool-NAME block; do not JSON-encode the argument.
For other tools, provide complete arguments matching the declared schema. Preserve any already-streamed content verbatim.
Never repeat completed actions, invent tool results, permissions, arguments or facts. Respect tool_choice, response_format and caller authorization."""


DEFAULT_CUSTOM_INSTRUCTIONS = ("Follow the caller's objective and supplied tool/runtime contract. "
    "Continue from actual tool results; correct recoverable errors without repeating uncertain actions. "
    "Report verified results and genuine blockers concisely.")

DEFAULT_REPAIR_INSTRUCTIONS = ("Preserve the original objective and authorized intent. "
    "Use one complete response envelope and the exact declared schema. "
    "Preserve published content; never invent arguments or replay completed actions.")
