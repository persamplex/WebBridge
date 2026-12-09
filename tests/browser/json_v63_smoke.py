import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><div id="composer"><div id="send" class="send-original" aria-label="Send message" style="cursor:pointer;padding:10px;width:55px;height:40px"><svg width="20" height="20"><path d="M1 1L18 10L1 19Z"/></svg></div></div><div id="custom-new" style="cursor:pointer;width:100px;padding:10px"><span>New chat</span></div><div id="manual" style="width:100px;padding:10px">Manual control</div><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span></main><script>
let turns=0,privateMode=false,lastTask="";
document.querySelector("#private").onclick=()=>{privateMode=true;document.querySelector("#private-indicator").hidden=false;document.querySelector("#private").hidden=true;document.querySelector("#messages").replaceChildren();turns=0};
document.querySelector("#send").onclick=()=>{
 const field=document.querySelector("#input"), raw=field.value,text=raw.startsWith("Reply with exactly: ")?raw.replace("Reply with exactly: ",""):(privateMode?"private":"normal")+":"+(++turns)+":"+raw;field.value="";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p class=sharedtext></p>";document.querySelector("#messages").append(a);
 if(raw.startsWith("API request:")){
   lastTask=raw;
   if(raw.includes("FIXTURE_BAD_ALWAYS"))a.querySelector("p").textContent="invalid";
   else if(raw.includes("FIXTURE_REPAIR"))a.querySelector("p").textContent="{broken";
   else if(raw.includes('"role":"tool"'))a.querySelector("p").textContent=JSON.stringify({content:"Tool result received",tool_calls:[]});
   else if(raw.includes("FIXTURE_CALL"))a.querySelector("p").textContent=JSON.stringify({content:null,tool_calls:[{function:{name:"lookup",arguments:{id:7}}}]});
   else a.querySelector("p").textContent='Here is JSON: '+JSON.stringify({count:3});
   return;
 }
 if(raw.startsWith("The API gateway could not serialize")){
   a.querySelector("p").textContent=lastTask.includes("FIXTURE_BAD_ALWAYS")?"still invalid":JSON.stringify({content:{count:5},tool_calls:[]});
   return;
 }
 if(raw==="MARKDOWN"){
   const final='<div><p>سلام! عدد 42 در متن باقی بماند.</p><p>سه مورد:</p><ul><li><strong>رنگ عسل</strong>: یک صفت.<span class="citation-badge">- 13 - 16 - 22</span></li><li><strong>لقب محبت‌آمیز</strong>: مانند honey.<sup data-citation-index="19">19</sup></li><li><em>نام افراد</em>: نمونه.</li></ul><p>اگر <strong>خبر خاصی</strong> دارید، بگویید.</p><pre><code class="language-python">if True:\\n    print(42)</code></pre></div>';
   a.innerHTML='<div><p>سلام! عدد 42 در متن باقی بماند.</p><p>سه مورد:</p><ul><li><strong>رنگ</strong></li></ul></div>';
   setTimeout(()=>{a.querySelector("strong").textContent="رنگ عسل"},700);
   setTimeout(()=>{a.innerHTML=final},1500);
   return;
 }
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,i+=10);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"JSON smoke "+uuid.uuid4().hex[:8]})
model="json-smoke-"+uuid.uuid4().hex[:8]
clone=model+"-account";c2=None
def wait(fn,pg,seconds=25):
 end=time.time()+seconds
 while time.time()<end:
  try:
   if fn():return
  except Exception:pass
  pg.wait_for_timeout(150)
 raise AssertionError("Condition not reached")
def saved():return next(m for m in api("api/models") if m["name"]==model)
try:
 with sync_playwright() as p:
  b=p.chromium.connect_over_cdp(os.environ.get("WEBBRIDGE_TEST_CDP","http://127.0.0.1:19499"));ctx=b.contexts[0]
  page=ctx.pages[0];page.set_viewport_size({"width":1440,"height":920});page.goto(base)
  page.get_by_placeholder("Enter your password").fill(credential);page.get_by_role("button",name="Sign in").click();page.get_by_role("heading",name="Workspace overview").wait_for()
  site=ctx.new_page();site.set_viewport_size({"width":1440,"height":920});site.goto("http://localhost:8765/")
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup.locator("#address").fill(base);popup.locator("#key").fill(c["key"]);popup.locator("#connect").click();popup.locator("#status.connected").wait_for(timeout=15000)
  site.bring_to_front();popup.reload();wait(lambda:"localhost" in popup.locator("#site").inner_text(),popup);popup.locator("#allow").click()
  frame=site.frame_locator("iframe[title='WebBridge Studio']")
  frame.get_by_text("Create or edit a model").wait_for(timeout=15000)
  frame.get_by_placeholder("my-web-model").fill(model);frame.get_by_role("button",name="Create model from this website").click();frame.get_by_role("heading",name="Element mapping",exact=True).wait_for(timeout=15000)
  site.on("dialog",lambda d:d.accept())
  def capture(role,label,selector):
   card=frame.locator(".element").filter(has_text=label)
   card.get_by_role("button",name="Capture",exact=True).click()
   site.get_by_text("WebBridge · Select ",exact=False).wait_for(timeout=10000)
   site.locator(selector).click()
   wait(lambda:card.get_by_role("button",name="Recapture").is_visible() and "Tested" in card.inner_text(),site)
  capture("input","Message input","#input");capture("send","Send button","#send")
  site.locator("#input").fill("Reply with exactly: Manual sample");site.locator("#send").click();site.locator("article[data-message-author-role=assistant] p").get_by_text("Manual sample",exact=True).wait_for()
  capture("response","Assistant response","article[data-message-author-role=assistant] p")
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  assert saved()["status"]=="ready",saved()["validation"]
  print("Model validated without a New chat control: PASS",flush=True)
  k=api("api/keys",{"name":"JSON smoke","models":[model]})
  try:
   def chat(msg,cid,**opts):
    body={"model":model,"messages":[{"role":"user","content":msg}],"webbridge":{"conversation_id":cid,"new_chat":True},**opts}
    req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
    with urllib.request.urlopen(req,timeout=140) as f:
     if not body.get("stream"):return json.loads(f.read())["choices"][0]
     chunks=[]
     for line in f:
      line=line.decode().strip()
      if line.startswith("data: ") and line!="data: [DONE]":
       j=json.loads(line[6:]);assert "error" not in j,j
       chunks.append(j["choices"][0])
     return chunks
   fmt={"type":"json_object"}
   out=chat("FIXTURE_JSON","json-1",response_format=fmt)
   assert json.loads(out["message"]["content"])=={"count":3},out
   print("Local JSON extraction from preamble: PASS",flush=True)
   out=chat("FIXTURE_REPAIR","json-2",response_format=fmt)
   assert json.loads(out["message"]["content"])=={"count":5},out
   assert any(e["model"]==model and e["stage"]=="json_bridge.repaired" for e in api("api/events"))
   print("One format-only correction to same upstream chat: PASS",flush=True)
   tools=[{"type":"function","function":{"name":"lookup","parameters":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"],"additionalProperties":False},"strict":True}}]
   chunks=chat("FIXTURE_CALL","tool-1",tools=tools,tool_choice="required",stream=True)
   assert chunks[-1]["finish_reason"]=="tool_calls",chunks
   call=next(c["delta"]["tool_calls"][0] for c in chunks if "tool_calls" in c["delta"])
   assert call["index"]==0 and json.loads(call["function"]["arguments"])=={"id":7}
   call.pop("index")
   out=chat("unused","tool-1",tools=tools,messages=[{"role":"user","content":"FIXTURE_CALL"},{"role":"assistant","content":None,"tool_calls":[call]},{"role":"tool","tool_call_id":call["id"],"content":"found"}])
   assert out["message"]["content"]=="Tool result received",out
   print("Standard SSE tool_calls and caller tool-result continuation: PASS",flush=True)
   try:chat("FIXTURE_BAD_ALWAYS","json-3",response_format=fmt);raise AssertionError("Expected bounded repair failure")
   except urllib.error.HTTPError as e:
    err=json.loads(e.read());assert e.code==502 and err["error"]["code"]=="invalid_model_response",err
   print("Bounded repair failure returns standard API error: PASS",flush=True)
   chunks=chat("MARKDOWN","normal-1",stream=True)
   assert len([c for c in chunks if c["delta"].get("content")])>=2,chunks
   assert chunks[-1]["finish_reason"]=="stop"
   print("Normal text live Markdown SSE regression: PASS",flush=True)
  finally:api("api/keys/"+k["id"],method="DELETE")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
