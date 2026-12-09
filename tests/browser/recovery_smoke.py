import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><button data-testid="composer-send" id="send">Send</button></main><script>
document.querySelector("#send").onclick=()=>{
 const field=document.querySelector("#input"), text=field.value.replace("Reply with exactly: ","");field.value="";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p></p>";document.querySelector("#messages").append(a);
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Recovery smoke "+uuid.uuid4().hex[:8]})
model="recovery-smoke-"+uuid.uuid4().hex[:8]
def wait(fn,pg,seconds=25):
 end=time.time()+seconds
 while time.time()<end:
  try:
   if fn():return
  except Exception:pass
  pg.wait_for_timeout(150)
 raise AssertionError("Condition not reached")
def saved():return next(m for m in api("api/models") if m["name"]==model)
clone=model+"-profile"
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
  site.on("dialog",lambda d:d.accept())
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  m=saved();assert m["status"]=="ready",m["validation"]
  assert len(m["validation"])==2 and all(v["duration_ms"]<5500 for v in m["validation"]),m["validation"]
  print("Accelerated exact validation without stop indicator:",[(v["expected"],v["duration_ms"],v["first_ms"]) for v in m["validation"]],flush=True)
  # Profile creation and policy settings from the dashboard, not from a privileged test-only endpoint.
  page.bring_to_front();page.reload();page.get_by_role("button",name="Profiles",exact=True).click()
  form=page.locator(".profile-form").first
  form.locator("select").nth(0).select_option(model)
  form.locator("input").fill(clone)
  form.locator("select").nth(1).select_option(c["id"])
  form.get_by_role("button",name="Create profile",exact=True).click()
  page.get_by_text("Profile created. Open its tab and validate it in Studio.",exact=True).wait_for(timeout=15000)
  cp=next(m for m in api("api/models") if m["name"]==clone)
  assert cp["profile"]!=saved()["profile"] and cp["status"]=="draft" and not cp["recovery"]["enabled"]
  assert cp["elements"]==saved()["elements"] and cp["tab_id"] is None
  print("Dashboard profile creation and distinct model ID: PASS",flush=True)
  page.locator(".profile-row").filter(has_text=model).filter(has_not_text=clone).click()
  recovery=page.locator(".profile-form").nth(1)
  recovery.locator("input[type=checkbox]").first.check()
  recovery.get_by_role("button",name="Return to Home URL",exact=False).click()
  recovery.get_by_role("button",name="Clear cookies and site data",exact=False).click()
  recovery.locator("input[type=number]").fill("10")
  page.on("dialog",lambda d:d.accept())
  recovery.get_by_role("button",name="Save recovery settings").click()
  page.get_by_text("Recovery settings saved",exact=True).wait_for(timeout=15000)
  assert saved()["recovery"]["steps"]==["reload","home","clear_site_data"]
  print("Recovery policy saved in dashboard: PASS",flush=True)
  other=ctx.new_page();other.goto("http://localhost:8765/");other.evaluate("localStorage.setItem('keep','yes');document.cookie='keep=yes;path=/'")
  site.evaluate("localStorage.setItem('testdata','keep');sessionStorage.setItem('sessiondata','keep');document.cookie='fixture=keep;path=/'")
  # Trigger an explicit send failure. Without local site approval recovery must not delete.
  page.bring_to_front();page.get_by_role("button",name="Playground",exact=True).first.click();page.locator("#pg-model").select_option(model)
  site.evaluate("document.querySelector('#send').disabled=true")
  page.get_by_role("textbox",name="Test message").fill("MUST NOT SEND")
  page.get_by_role("button",name="Send message").click()
  page.locator(".pg-error").get_by_text("Enable site-data recovery in the extension on this website first",exact=False).wait_for(timeout=25000)
  assert site.evaluate("localStorage.getItem('testdata')")=="keep"
  print("Destructive recovery refused without local approval: PASS",flush=True)
  # Trigger a submitted message that never produces an assistant response.
  site.evaluate("document.querySelector('#send').disabled=false; document.querySelector('#send').onclick=()=>{document.body.dataset.sent='yes'}")
  page.get_by_role("textbox",name="Test message").fill("NO RESPONSE")
  page.get_by_role("button",name="Send message").click()
  page.locator(".pg-error").get_by_text("No new assistant response detected",exact=False).wait_for(timeout=25000)
  assert site.locator("body").get_attribute("data-sent")=="yes"
  assert "Enable site-data recovery" in page.locator(".pg-error").inner_text()
  assert site.evaluate("localStorage.getItem('testdata')")=="keep"
  site.reload()
  print("Missing response triggers recovery policy without duplicate submission: PASS",flush=True)
  # Grant origin-specific opt-in through popup; browsingData permission is pregranted only in this test build.
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  site.bring_to_front();popup.reload();wait(lambda:"127.0.0.1" in popup.locator("#site").inner_text(),popup)
  popup.locator(".recovery-permission summary").click()
  popup.on("dialog",lambda d:d.accept())
  popup.locator("#recoveryPermission").click()
  popup.get_by_role("button",name="Disable site-data recovery").wait_for(timeout=10000)
  page.bring_to_front()
  site.evaluate("document.querySelector('#send').disabled=true")
  page.get_by_role("textbox",name="Test message").fill("MUST NOT SEND AGAIN")
  page.get_by_role("button",name="Send message").click()
  page.locator(".pg-error").get_by_text("Recovery completed. Request was not resent.",exact=False).wait_for(timeout=45000)
  assert site.evaluate("localStorage.getItem('testdata')") is None
  assert site.evaluate("sessionStorage.getItem('sessiondata')") is None
  assert "fixture=" not in site.evaluate("document.cookie")
  assert other.evaluate("localStorage.getItem('keep')")=="yes"
  assert "keep=yes" in other.evaluate("document.cookie")
  assert site.locator("article[data-message-author-role=user]").count()==0
  print("Site-specific cookies/storage cleared, unrelated origin retained, no automatic resend: PASS",flush=True)
  page.screenshot(path="recovery-v57.png")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"]]:
  try:api(path,method="DELETE")
  except Exception:pass
