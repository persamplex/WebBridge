import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><button data-testid="composer-send" id="send">Send</button><button id="mode" aria-label="Reasoning effort" aria-expanded="false">Effort</button><div id="effort-menu" hidden><input id="effort" aria-label="Power" type="range" min="0" max="2" step="1" value="0"></div><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span></main><script>
let turns=0,privateMode=false;
const mode=document.querySelector("#mode"),menu=document.querySelector("#effort-menu"),effort=document.querySelector("#effort");
document.body.dataset.toggles="0";
mode.onclick=()=>{menu.hidden=!menu.hidden;mode.setAttribute("aria-expanded",String(!menu.hidden));document.body.dataset.toggles=String(Number(document.body.dataset.toggles)+1)};
effort.onchange=()=>{if(document.body.dataset.rejectOnce==="yes"){effort.value="0";document.body.dataset.rejectOnce="no"}};

document.querySelector("#private").onclick=()=>{privateMode=true;document.querySelector("#private-indicator").hidden=false;document.querySelector("#private").hidden=true;document.querySelector("#messages").replaceChildren();turns=0};
document.querySelector("#send").onclick=()=>{
 const field=document.querySelector("#input"), raw=field.value,text=raw.startsWith("Reply with exactly: ")?raw.replace("Reply with exactly: ",""):"effort:"+effort.value+":"+raw;field.value="";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p class=sharedtext></p>";document.querySelector("#messages").append(a);
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Workflow smoke "+uuid.uuid4().hex[:8]})
model="workflow-smoke-"+uuid.uuid4().hex[:8]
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
  capture("private_chat","Private chat","#private")
  site.locator("#input").fill("Reply with exactly: Manual sample");site.locator("#send").click();site.locator("article[data-message-author-role=assistant] p").get_by_text("Manual sample",exact=True).wait_for()
  capture("response","Assistant response","article[data-message-author-role=assistant] p")
  high=frame.locator(".preset-card").filter(has_text="Effort high")
  high.get_by_role("button",name="Record preset").click()
  site.get_by_role("button",name="Verify selection").wait_for()
  site.locator("#mode").click()
  site.locator("#effort").focus();site.locator("#effort").press("End")
  site.get_by_role("button",name="Finish",exact=True).click()
  high.get_by_role("button",name="Test preset").wait_for(timeout=15000)
  assert [x["operation"] for x in saved()["workflows"]["reasoning_high"]]==["click","range"]
  toggles=site.locator("body").get_attribute("data-toggles")
  high.get_by_role("button",name="Test preset").click()
  frame.get_by_text("Preset replay and verification succeeded",exact=True).wait_for(timeout=15000)
  assert site.locator("body").get_attribute("data-toggles")==toggles
  print("Studio preset test does not close an already open menu: PASS",flush=True)
  frame.get_by_role("button",name="Fallback rules",exact=True).click()
  frame.get_by_text("Enable fallback rules",exact=True).click()
  frame.get_by_role("button",name="Add rule",exact=True).click()
  card=frame.locator(".rule-card").first
  card.locator(".rule-edit input").first.fill("Workflow recovery")
  card.locator(".rule-edit ~ select").count()
  card.locator("select").nth(0).select_option("failure")
  card.locator(".rule-condition select").select_option("workflow_failed")
  card.locator("input[placeholder='Error message']").fill("Workflow setup failed")
  frame.get_by_role("button",name="Save rules",exact=True).click()
  frame.get_by_text("Fallback rules saved",exact=True).wait_for(timeout=15000)
  assert saved()["fallback"]["rules"][0]["groups"][0]["conditions"][0]["kind"]=="workflow_failed"
  frame.get_by_role("button",name="Element mapping",exact=True).click()
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  assert saved()["status"]=="ready",saved()["validation"]
  k=api("api/keys",{"name":"conversation smoke","models":[model]})
  try:
   def chat(msg):
    body={"model":model,"reasoning_effort":"high","messages":[{"role":"user","content":msg}],"webbridge":{"conversation_id":"workflow-a","new_chat":True}}
    req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
    with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())["choices"][0]["message"]["content"]
   a=chat("first")
   assert a=="effort:2:first",a
   wait(lambda:any(x!=site and x.url.startswith("http://localhost:8765") for x in ctx.pages),site,10)
   target=next(x for x in ctx.pages if x!=site and x.url.startswith("http://localhost:8765"))
   assert target.locator("body").get_attribute("data-toggles")=="1"
   assert chat("second")=="effort:2:second"
   assert target.locator("body").get_attribute("data-toggles")=="1"
   print("Closed menu opens once; already-open menu and matching slider value skip both steps: PASS",flush=True)
   target.evaluate("document.querySelector('#effort').value='0';document.body.dataset.rejectOnce='yes'")
   assert chat("third")=="effort:2:third"
   assert target.locator("body").get_attribute("data-toggles")=="1"
   events=api("api/events")
   assert any(e["stage"]=="workflow.step.retrying" and e["model"]==model for e in events)
   assert any(e["stage"]=="workflow.step.skipped" and "reasoning_high" in e["detail"] for e in events)
   print("Idempotent slider retry and detailed workflow logs: PASS",flush=True)
   count=target.locator("article[data-message-author-role=user]").count()
   target.evaluate("document.querySelector('#effort').remove()")
   try:chat("must not send");raise AssertionError("Expected workflow failure")
   except urllib.error.HTTPError as e:
    detail=json.loads(e.read())["detail"]
    assert "reasoning_high" in detail and "step" in detail and "Workflow setup failed" in detail,detail
   assert target.locator("article[data-message-author-role=user]").count()==count
   print("Workflow failure fallback returns custom error without sending prompt: PASS",flush=True)
   page.bring_to_front();page.reload();page.get_by_role("button",name="Playground",exact=True).first.click()
   page.locator("#pg-model").select_option(model)
   page.locator("#pg-effort").select_option("high")
   page.get_by_role("textbox",name="Test message").fill("Playground test")
   page.get_by_role("button",name="Send message").click()
   page.locator(".pg-turn.assistant .pg-state").get_by_text("Completed",exact=True).wait_for(timeout=30000)
   trace=page.locator(".pg-execution")
   trace.locator("summary").click()
   assert "reasoning_high" in trace.inner_text() and "Sending message" in trace.inner_text() and "Preparing conversation" in trace.inner_text(),trace.inner_text()
   print("Playground live stages and retained execution trace: PASS",flush=True)
  finally:api("api/keys/"+k["id"],method="DELETE")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
