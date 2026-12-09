import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><button data-testid="composer-send" id="send">Send</button><button id="stop" data-testid="composer-stop" aria-label="Stop generating" hidden>Stop</button><button id="mode" data-testid="mode">Instant</button><div id="menu" hidden><button role="menuitemradio" class="option" aria-checked="false">Fast</button><button role="menuitemradio" class="option" aria-checked="false">Deep</button></div><input id="effort" type="range" min="0" max="2" step="1" value="0"></main><script>
const mode=document.querySelector("#mode"),menu=document.querySelector("#menu");
mode.onclick=()=>menu.hidden=!menu.hidden;
for(const item of menu.children)item.onclick=()=>{mode.textContent=item.textContent;menu.hidden=true};
document.querySelector("#send").onclick=()=>{
 const field=document.querySelector("#input"), raw=field.value.replace("Reply with exactly: ",""),text=raw==="MODE" ? mode.textContent : raw==="RANGE" ? document.querySelector("#effort").value : raw;field.value="";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p></p>";document.querySelector("#messages").append(a);
 if(raw==="REWRITE"||raw==="CANCEL"){
 const stop=document.querySelector("#stop");stop.hidden=false;document.querySelector("#send").hidden=true;
 const finish=()=>{stop.hidden=true;document.querySelector("#send").hidden=false};
 
 a.querySelector("p").textContent="Thinking";
 const reason=document.createElement("div");reason.dataset.role="reasoning";reason.textContent="Visible analysis sample";a.prepend(reason);
 const first=setTimeout(()=>{a.querySelector("p").textContent="Initial draft"},2200);
 const last=setTimeout(()=>{a.querySelector("p").textContent="Final revised answer";finish()},raw==="CANCEL"?30000:3500);
 stop.onclick=()=>{clearTimeout(first);clearTimeout(last);a.querySelector("p").textContent="Stopped";finish();document.body.dataset.stopped="yes"};
 
 return;
 }
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Thinking smoke "+uuid.uuid4().hex[:8]})
model="thinking-smoke-"+uuid.uuid4().hex[:8]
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
  site=ctx.new_page();site.set_viewport_size({"width":1440,"height":920});site.goto("http://127.0.0.1:8765/")
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup.locator("#address").fill(base);popup.locator("#key").fill(c["key"]);popup.locator("#connect").click();popup.locator("#status.connected").wait_for(timeout=15000)
  site.bring_to_front();popup.reload();wait(lambda:"127.0.0.1" in popup.locator("#site").inner_text(),popup);popup.locator("#allow").click()
  frame=site.frame_locator("iframe[title='WebBridge Studio']")
  frame.get_by_text("Create or edit a model").wait_for(timeout=15000)
  frame.get_by_placeholder("my-web-model").fill(model);frame.get_by_role("button",name="Create model from this website").click();frame.get_by_text("Element mapping",exact=True).wait_for(timeout=15000)
  assert frame.locator(".phase-row select").input_value()=="auto"
  frame.get_by_text("Current page: home",exact=False).count()
  def capture(role,label,selector):
   card=frame.locator(".element").filter(has_text=label)
   card.get_by_role("button",name="Capture",exact=True).click()
   site.get_by_text("WebBridge · Select "+role+" · Esc to cancel",exact=False).wait_for(timeout=10000)
   site.locator(selector).click()
   wait(lambda:card.get_by_role("button",name="Recapture").is_visible() and "Tested" in card.inner_text(),site)
  capture("input","Message input","#input");capture("send","Send button","#send")
  assert saved()["elements"]["input"]["phase"]=="any" and saved()["elements"]["send"]["phase"]=="any"
  site.locator("#input").fill("Manual sample");site.locator("#send").click();site.locator("article[data-message-author-role=assistant] p").get_by_text("Manual sample",exact=True).wait_for()
  frame.get_by_text("Current page: In chat",exact=True).wait_for(timeout=12000)
  assert site.url.endswith("/")
  capture("response","Assistant response","article[data-message-author-role=assistant] p")
  assert saved()["elements"]["response"]["phase"]=="chat"
  print("Automatic scope and same-URL home-to-chat detection: PASS",flush=True)
  # Record a two-click menu preset plus an explicit read-only verification.
  high=frame.locator(".preset-card").filter(has_text="Effort high")
  high.get_by_role("button",name="Record preset").click()
  site.get_by_role("button",name="Verify selection").wait_for()
  site.locator("#mode").click()
  site.get_by_role("menuitemradio",name="Deep").click()
  site.get_by_role("button",name="Verify selection").click()
  site.locator("#mode").click()
  site.get_by_role("button",name="Finish",exact=True).click()
  high.get_by_role("button",name="Test preset").wait_for(timeout=15000)
  assert [x["operation"] for x in saved()["workflows"]["reasoning_high"]]==["click","click","verify"]
  site.evaluate("document.querySelector('#mode').textContent='Instant'")
  high.get_by_role("button",name="Test preset").click()
  frame.get_by_text("Preset replay and verification succeeded",exact=True).wait_for(timeout=15000)
  assert site.locator("#mode").inner_text()=="Deep"
  print("Reasoning menu preset record, replay and selected-state check: PASS",flush=True)
  site.on("dialog",lambda d:d.accept())
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  m=saved();assert m["status"]=="ready",m["validation"]
  assert len(m["validation"])==2 and all(v["duration_ms"]<5500 for v in m["validation"]),m["validation"]
  print("Accelerated exact validation without stop indicator:",[(v["expected"],v["duration_ms"],v["first_ms"]) for v in m["validation"]],flush=True)
  page.bring_to_front();page.reload();page.get_by_role("button",name="Playground",exact=True).first.click()
  page.locator("#pg-model").select_option(model)
  page.locator("#pg-effort").select_option("high")
  site.evaluate("document.querySelector('#mode').textContent='Instant'")
  page.get_by_role("textbox",name="Test message").fill("REWRITE")
  page.get_by_role("button",name="Send message").click()
  text=page.locator(".pg-turn.assistant .pg-text")
  page.wait_for_timeout(1200)
  assert "Thinking" not in text.inner_text()
  assert "Visible analysis sample" not in text.inner_text()
  page.locator(".pg-reasoning").get_by_text("Visible analysis sample",exact=True).wait_for(timeout=10000)
  page.get_by_text("Stop detected",exact=True).wait_for(timeout=10000)
  text.get_by_text("Initial draft",exact=True).wait_for(timeout=15000)
  text.get_by_text("Final revised answer",exact=True).wait_for(timeout=15000)
  page.locator(".pg-turn.assistant .pg-state").get_by_text("Completed",exact=True).wait_for(timeout=20000)
  assert page.locator(".pg-error").count()==0
  assert text.inner_text()=="Final revised answer"
  print("Thinking suppressed; actual rewritten text replaced in Playground; stream completed: PASS",flush=True)
  k=api("api/keys",{"name":"Thinking smoke "+model,"models":[model]})
  try:
   result=[]
   def request():
    try:
     body={"model":model,"reasoning_effort":"high","messages":[{"role":"user","content":"REWRITE"}],"stream":True,"webbridge":{"include_reasoning":True}}
     req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
     chunks=[];reasons=[];done=False;finish=False
     with urllib.request.urlopen(req,timeout=140) as f:
      for line in f:
       line=line.decode().strip()
       if not line.startswith("data: "):continue
       value=line[6:]
       if value=="[DONE]":done=True;break
       j=json.loads(value);assert "error" not in j,j
       choice=j["choices"][0];chunks.append(choice["delta"].get("content",""));reasons.append(choice["delta"].get("reasoning_content",""));finish=finish or choice["finish_reason"]=="stop"
     result.append(("".join(chunks),"".join(reasons),done,finish))
    except Exception as e:result.append(e)
   # Previous message can have the same final text. New DOM identity plus multiplicity distinguishes it.
   thread=threading.Thread(target=request);thread.start()
   wait(lambda:not thread.is_alive(),site,40)
   assert result==[("Final revised answer","Visible analysis sample",True,True)],result
   print("Public API reasoning auto-buffered SSE: complete exact answer, no placeholder or draft: PASS",flush=True)
  finally:api("api/keys/"+k["id"],method="DELETE")
  page.get_by_role("textbox",name="Test message").fill("CANCEL")
  page.get_by_role("button",name="Send message").click()
  page.get_by_text("Stop detected",exact=True).wait_for(timeout=15000)
  page.get_by_role("button",name="Stop test").click()
  wait(lambda:site.locator("body").get_attribute("data-stopped")=="yes",site,15)
  assert site.locator("#send").is_visible()
  print("Automatic Stop detection and actual website cancellation: PASS",flush=True)
finally:
 time.sleep(2)
 for path in ["api/models/"+model,"api/clients/"+c["id"]]:
  try:api(path,method="DELETE")
  except Exception:pass
