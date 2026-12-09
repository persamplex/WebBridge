import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><button data-testid="composer-send" id="send">Send</button><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span></main><script>
let turns=0,privateMode=false;
document.querySelector("#private").onclick=()=>{privateMode=true;document.querySelector("#private-indicator").hidden=false;document.querySelector("#private").hidden=true;document.querySelector("#messages").replaceChildren();turns=0};
document.querySelector("#send").onclick=()=>{
 const field=document.querySelector("#input"), raw=field.value,text=raw.startsWith("Reply with exactly: ")?raw.replace("Reply with exactly: ",""):(privateMode?"private":"normal")+":"+(++turns)+":"+raw;field.value="";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p class=sharedtext></p>";document.querySelector("#messages").append(a);
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Accounts smoke "+uuid.uuid4().hex[:8]})
model="accounts-smoke-"+uuid.uuid4().hex[:8]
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
  site.evaluate("localStorage.setItem('identity','A');sessionStorage.setItem('session','A');document.cookie='fixture=A;path=/'")
  frame.get_by_role("button",name="Website accounts",exact=True).click()
  frame.get_by_role("button",name="Save current session",exact=True).click()
  frame.get_by_text("Saved locally",exact=True).wait_for(timeout=10000)
  frame.get_by_placeholder("Account name").fill("Second")
  frame.get_by_role("button",name="Add account",exact=True).click()
  wait(lambda:site.evaluate("localStorage.getItem('identity')") is None,site)
  frame.get_by_role("button",name="Website accounts",exact=True).click(timeout=15000)
  assert "fixture=" not in site.evaluate("document.cookie")
  assert site.evaluate("sessionStorage.getItem('session')") is None
  site.evaluate("localStorage.setItem('identity','B');sessionStorage.setItem('session','B');document.cookie='fixture=B;path=/'")
  frame.get_by_role("button",name="Save current session",exact=True).click()
  frame.get_by_text("Saved locally",exact=True).wait_for(timeout=10000)
  frame.locator(".account-card").filter(has_text="Default account").get_by_role("button",name="Switch account").click()
  wait(lambda:site.evaluate("localStorage.getItem('identity')")=="A",site)
  frame.get_by_role("button",name="Website accounts",exact=True).click(timeout=15000)
  assert site.evaluate("sessionStorage.getItem('session')")=="A"
  assert "fixture=A" in site.evaluate("document.cookie")
  frame.locator(".account-card").filter(has_text="Second").get_by_role("button",name="Switch account").click()
  wait(lambda:site.evaluate("localStorage.getItem('identity')")=="B",site)
  frame.get_by_role("button",name="Website accounts",exact=True).click(timeout=15000)
  assert site.evaluate("sessionStorage.getItem('session')")=="B"
  assert "fixture=B" in site.evaluate("document.cookie")
  print("Same browser account switching A → B → A → B: cookies, local and session storage PASS",flush=True)
  frame.locator(".account-card").filter(has_text="Second").get_by_role("button",name="Set as default").click()
  frame.get_by_text("Saved locally",exact=True).wait_for()
  assert "Default account" in frame.locator(".account-card").filter(has_text="Second").inner_text()
  frame.get_by_role("button",name="Fallback rules",exact=True).click()
  frame.get_by_text("Enable fallback rules",exact=True).click()
  frame.get_by_role("button",name="Use timeout template",exact=True).click()
  frame.get_by_role("button",name="Done",exact=True).click()
  assert "NOT" in frame.locator(".rule-summary").inner_text()
  assert frame.locator(".rule-condition").count()==0
  frame.get_by_role("button",name="Edit",exact=True).click()
  frame.get_by_text("Clear cookies and site data",exact=True).click()
  frame.get_by_role("button",name="Save rules",exact=True).click()
  frame.get_by_text("Fallback rules saved",exact=True).wait_for(timeout=15000)
  assert saved()["fallback"]["rules"][0]["groups"][0]["conditions"][1]["negate"]
  print("Collapsed IF/THEN rule summary and timeout template: PASS",flush=True)
  frame.get_by_role("button",name="Studio settings",exact=True).click()
  frame.get_by_text("Permission enabled",exact=True).wait_for()
  page.bring_to_front();page.reload();page.get_by_role("button",name="Profiles",exact=True).click()
  page.locator(".profile-row").filter(has_text=model).click()
  page.get_by_text("Allow site-data deletion",exact=True).click()
  wait(lambda:saved().get("recovery_data_allowed") is False,page)
  site.bring_to_front()
  frame.get_by_text("Disabled in dashboard",exact=True).wait_for(timeout=15000)
  print("Default-on recovery permission controlled by dashboard: PASS",flush=True)
  frame.get_by_role("button",name="Element mapping",exact=True).click()
  def capture(role,label,selector):
   card=frame.locator(".element").filter(has_text=label)
   card.get_by_role("button",name="Capture",exact=True).click()
   site.get_by_text("WebBridge · Select "+role.replace("_"," ")+" · Esc to cancel",exact=False).wait_for(timeout=10000)
   site.locator(selector).click()
   wait(lambda:card.get_by_role("button",name="Recapture").is_visible() and "Tested" in card.inner_text(),site)
  capture("input","Message input","#input");capture("send","Send button","#send")
  capture("private_chat","Private chat","#private")
  site.locator("#input").fill("Reply with exactly: Manual sample");site.locator("#send").click();site.locator("article[data-message-author-role=assistant] p").get_by_text("Manual sample",exact=True).wait_for()
  capture("response","Assistant response","article[data-message-author-role=assistant] p")
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  assert saved()["status"]=="ready",saved()["validation"]
  print("Model validated without a New chat control: PASS",flush=True)
  k=api("api/keys",{"name":"conversation smoke","models":[model]})
  try:
   def chat(msg,opts):
    body={"model":model,"messages":[{"role":"user","content":msg}],"webbridge":opts}
    req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
    with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())["choices"][0]["message"]["content"]
   a=chat("first",{"conversation_id":"normal-a","new_chat":True})
   assert a=="normal:1:first",a
   b=chat("second",{"conversation_id":"normal-a","new_chat":True})
   assert b=="normal:2:second",b
   cval=chat("other",{"conversation_id":"normal-b","new_chat":True})
   assert cval=="normal:1:other",cval
   print("New chat fallback Home; same conversation reuses tab; distinct ID creates independent tab: PASS",flush=True)
   d=chat("first",{"conversation_id":"private-a","private_chat":True})
   assert d=="private:1:first",d
   e=chat("second",{"conversation_id":"private-a","private_chat":True})
   assert e=="private:2:second",e
   print("Private chat activates once and continues in same tab: PASS",flush=True)
  finally:api("api/keys/"+k["id"],method="DELETE")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
