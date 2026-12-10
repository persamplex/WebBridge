"""Real Chromium + MV3 extension + isolated WebBridge; no production profile."""
import json, os, time, threading, tempfile, subprocess, shutil, uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from playwright.sync_api import sync_playwright
BASE="http://127.0.0.1:19684"
TOKEN="idle-e2e-local-only-token-01234567890123456789"
SITE="http://127.0.0.1:19685"
EXT="/tmp/wb-idle-e2e-extension"
HTML='''<!doctype html><meta charset=utf-8><style>body{margin:40px}textarea{width:400px;height:80px}article{padding:10px}</style>
<div id="messages"></div><textarea id="input"></textarea><button id="send">Send</button><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span>
<script>let turns=0,privateMode=false;const q=s=>document.querySelector(s);
q('#private').onclick=()=>{privateMode=true;q('#private-indicator').hidden=false;q('#private').hidden=true};
q('#send').onclick=()=>{let raw=q('#input').value;q('#input').value='';let text=raw.startsWith('Reply with exactly: ')?raw.slice(20):(privateMode?'private':'normal')+':'+(++turns)+':'+raw;let u=document.createElement('article');u.dataset.messageAuthorRole='user';u.textContent=raw;q('#messages').append(u);let a=document.createElement('article');a.dataset.messageAuthorRole='assistant';a.innerHTML='<p></p>';q('#messages').append(a);let i=0;const timer=setInterval(()=>{a.firstChild.textContent=text.slice(0,i+=6);if(i>=text.length)clearInterval(timer)},80);};
</script>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.end_headers();self.wfile.write(HTML.encode())
 def log_message(self,*a):pass
def api(path,body=None,method=None,token=TOKEN):
 req=urllib.request.Request(BASE+path,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+token},method=method)
 with urllib.request.urlopen(req,timeout=140) as r:return json.load(r)
def wait(fn,timeout=35):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  try:
   v=fn()
   if v:return v
  except Exception:pass
  time.sleep(.15)
 raise AssertionError("Condition not reached")
server=ThreadingHTTPServer(("127.0.0.1",19685),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
profile=tempfile.mkdtemp(prefix="wb-idle-chromium-")
proc=subprocess.Popen(["chromium","--headless=new","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=19686","--user-data-dir="+profile,"--disable-extensions-except="+EXT,"--load-extension="+EXT,"about:blank"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
 wait(lambda:api("/health"))
 client=api("/api/clients",{"name":"Idle E2E isolated browser"})
 with sync_playwright() as p:
  wait(lambda:urllib.request.urlopen("http://127.0.0.1:19686/json/version",timeout=1))
  b=p.chromium.connect_over_cdp("http://127.0.0.1:19686");ctx=b.contexts[0]
  worker=wait(lambda:next((w for w in ctx.service_workers if w.url.endswith("/worker.js")),None))
  worker.evaluate("(v)=>chrome.storage.local.set(v)",{"address":BASE,"key":client["key"],"enabled":True})
  worker.evaluate("()=>connect()")
  wait(lambda:worker.evaluate("()=>state.status==='connected'"))
  print("Real browser connected",flush=True)
  def snapshot():
   return worker.evaluate("""async()=>({spares:[...idleTabs.values()],claims:[...idleClaims.values()],opening:openingKeys.size,tabs:await chrome.tabs.query({}),storage:await chrome.storage.session.get(null)})""")
  def idle():
   return next((e for e in snapshot()["spares"] if e["ready"]),None)
  def chat(cid,text,private=False,stream=False,history=None):
   body={"model":"idle-fixture","messages":history or [{"role":"user","content":text}],"stream":stream,"webbridge":{"conversation_id":cid,"private_chat":private,"new_chat":True,"activity_summaries":False}}
   req=urllib.request.Request(BASE+"/api/playground/chat",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+TOKEN})
   start=time.monotonic()
   with urllib.request.urlopen(req,timeout=140) as r:
    if not stream:return json.load(r)["choices"][0]["message"]["content"],time.monotonic()-start
    chunks=[];done=False
    for line in r:
     line=line.decode().strip()
     if not line.startswith("data: "):continue
     if line[6:]=="[DONE]":done=True;break
     obj=json.loads(line[6:]);assert "error" not in obj,obj
     part=(obj.get("choices") or [{}])[0].get("delta",{}).get("content")
     if part:chunks.append(part)
    assert done and chunks
    return "".join(chunks),time.monotonic()-start
  elements={r:{"role":r,"tag":tag,"selectors":[sel],"phase":"any"} for r,tag,sel in [("input","textarea","#input"),("send","button","#send"),("response","p","article[data-message-author-role=assistant] p"),("private_chat","button","#private"),("private_indicator","span","#private-indicator")]}
  # Seed a ready fixture through the isolated DB only. Actual API/extension path below is real.
  model={"name":"idle-fixture","url":SITE+"/","client_id":client["id"],"profile":str(uuid.uuid4()),"status":"ready","version":1,"elements":elements,"workflows":{},"validation":[],"session":{"home_url":SITE+"/","strategy":"home","quiet_seconds":3,"strict_completion":False}}
  # Imported model is draft; the test worker runs a real validation on its actual profile tab.
  imported=api("/api/models/import",{"name":model["name"],"url":model["url"],"client_id":client["id"],"elements":elements,"session":model["session"]})
  model=imported
  api("/api/models/idle-fixture/open",{},method="POST")
  validated=api("/api/models/idle-fixture/validate",{},method="POST")
  assert validated["status"]=="ready",validated.get("validation")
  api("/api/settings/idle-page",{"enabled":True},"PUT")
  first=wait(idle);assert len(snapshot()["spares"])==1
  print("Ready spare:",first["id"],flush=True)
  # Compare allocation RPC latency separately; the chat includes website generation.
  ans,warm=chat("warm-a","alpha")
  assert "alpha" in ans,ans
  events=api("/api/events")
  print("Warm chat",round(warm,3),"seconds",flush=True)
  fresh=wait(lambda:(e if (e:=idle()) and e["id"]!=first["id"] else None))
  snap=snapshot();assert first["id"] in [v for k,v in snap["storage"].items() if k.startswith("conversation_")]
  assert not snap["claims"] and not snap["opening"] and len(snap["spares"])==1
  ans,_=chat("warm-a","beta")
  assert "beta" in ans and idle()["id"]==fresh["id"]
  print("Atomic claim, replacement, same conversation reuse: PASS",flush=True)
  ans,_=chat("private-a","private payload",True)
  assert ans.startswith("private:"),ans
  assert idle()["id"]==fresh["id"]
  print("Private does not consume normal spare: PASS",flush=True)
  # Invalid readiness must close a still-owned spare and fall back to a clean tab.
  worker.evaluate("(id)=>chrome.scripting.executeScript({target:{tabId:id},func:()=>{document.querySelector('#input').value='stale draft'}})",fresh["id"])
  ans,_=chat("failed-claim","clean fallback")
  assert "clean fallback" in ans
  wait(lambda:fresh["id"] not in [t["id"] for t in snapshot()["tabs"]])
  fresh=wait(idle)
  print("Failed warm claim disposed; clean cold fallback: PASS",flush=True)
  # Account operations must retire spare before comparing other related tabs.
  # Close fixture conversations/profile tabs to meet pre-existing account isolation rule.
  all_tabs=snapshot()["tabs"]
  account_tab=worker.evaluate("(url)=>chrome.tabs.create({url,active:true})",SITE+"/")
  for t in all_tabs:
   if t.get("url","").startswith(SITE) and t["id"]!=fresh["id"]:
    worker.evaluate("(id)=>chrome.tabs.remove(id)",t["id"])
  wait(lambda:worker.evaluate("(id)=>chrome.tabs.get(id).then(t=>t.status==='complete')",account_tab["id"]))
  result=worker.evaluate("([id,origin])=>accountAction(id,origin,{action:'save'})",[account_tab["id"],SITE])
  assert result["accounts"][0]["saved"]
  wait(lambda:fresh["id"] not in [t["id"] for t in snapshot()["tabs"]])
  fresh=wait(idle)
  print("Account save retires stale spare and creates fresh one: PASS",flush=True)
  # Recreate a conversation for the remaining assertions.
  ans,_=chat("post-account","after account save")
  assert "after account save" in ans
  snap=snapshot();first={"id":next(v for k,v in snap["storage"].items() if k.startswith("conversation_"))}
  fresh=wait(idle)
  # Disable removes spare only; existing conversations remain.
  before=snapshot();api("/api/settings/idle-page",{"enabled":False},"PUT")
  wait(lambda:not snapshot()["spares"])
  after=snapshot();assert fresh["id"] not in [t["id"] for t in after["tabs"]]
  assert first["id"] in [t["id"] for t in after["tabs"]]
  ans,cold=chat("cold-a","gamma")
  assert "gamma" in ans
  print("Disable cleanup and cold chat",round(cold,3),"seconds: PASS",flush=True)
  api("/api/settings/idle-page",{"enabled":True},"PUT");e=wait(idle)
  worker.evaluate("(id)=>chrome.tabs.update(id,{active:true})",e["id"])
  wait(lambda:(x if (x:=idle()) and x["id"]!=e["id"] else None))
  assert e["id"] in [t["id"] for t in snapshot()["tabs"]]
  print("User activation releases ownership without closing tab: PASS",flush=True)
  # Concurrent distinct conversations are safe and never share bindings.
  with ThreadPoolExecutor(max_workers=2) as pool:
   results=list(pool.map(lambda i:chat("parallel-"+str(i),"parallel-"+str(i)),range(2)))
  assert all("parallel-"+str(i) in result[0] for i,result in enumerate(results))
  bindings=[v for k,v in snapshot()["storage"].items() if k.startswith("conversation_")]
  assert len(bindings)==len(set(bindings))
  print("Concurrent API conversations have unique tabs: PASS",flush=True)
  # TTL cannot close a streaming chat. Existing tabs may expire normally afterward.
  api("/api/clients/"+client["id"]+"/settings",{"tab_ttl_seconds":3},"PUT")
  out,elapsed=chat("ttl-stream","streaming content "*25,stream=True)
  assert "streaming content" in out and elapsed>3
  print("Streaming survives 3s TTL:",round(elapsed,2),"seconds: PASS",flush=True)
  api("/api/clients/"+client["id"]+"/settings",{"tab_ttl_seconds":0},"PUT")
  api("/api/settings/idle-page",{"enabled":False},"PUT");wait(lambda:not snapshot()["spares"])
  assert not snapshot()["claims"] and not snapshot()["opening"]
  print("Final ownership cleanup: PASS",flush=True)
finally:
 proc.terminate()
 try:proc.wait(timeout=10)
 except subprocess.TimeoutExpired:proc.kill();proc.wait()
 shutil.rmtree(profile,ignore_errors=True);server.shutdown()
