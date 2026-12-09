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
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p class=sharedtext></p>";document.querySelector("#messages").append(a);
 let i=0;const timer=setInterval(()=>{a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length)clearInterval(timer)},90);
};
</script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Rules smoke "+uuid.uuid4().hex[:8]})
model="rules-smoke-"+uuid.uuid4().hex[:8]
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
  site=ctx.new_page();site.set_viewport_size({"width":1440,"height":920});site.goto("http://127.0.0.1:8765/")
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup.locator("#address").fill(base);popup.locator("#key").fill(c["key"]);popup.locator("#connect").click();popup.locator("#status.connected").wait_for(timeout=15000)
  site.bring_to_front();popup.reload();wait(lambda:"127.0.0.1" in popup.locator("#site").inner_text(),popup);popup.locator("#allow").click()
  frame=site.frame_locator("iframe[title='WebBridge Studio']")
  frame.get_by_text("Create or edit a model").wait_for(timeout=15000)
  frame.get_by_placeholder("my-web-model").fill(model);frame.get_by_role("button",name="Create model from this website").click();frame.get_by_role("heading",name="Element mapping",exact=True).wait_for(timeout=15000)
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
  # A generic reasoning paragraph also matches the actual assistant answer.
  capture("reasoning","Visible reasoning","article[data-message-author-role=assistant] p")
  assert saved()["elements"]["reasoning"]["selectors"]
  site.on("dialog",lambda d:d.accept())
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  m=saved();assert m["status"]=="ready",m["validation"]
  assert len(m["validation"])==2 and all(v["duration_ms"]<5500 for v in m["validation"]),m["validation"]
  print("Accelerated exact validation without stop indicator:",[(v["expected"],v["duration_ms"],v["first_ms"]) for v in m["validation"]],flush=True)
  print("Shared reasoning paragraph cannot suppress final PING/PONG: PASS",flush=True)
  frame.get_by_role("button",name="Delete element",exact=True).nth(3).click()
  wait(lambda:"reasoning" not in saved()["elements"],site)
  print("Direct marker deletion in Studio: PASS",flush=True)
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  assert saved()["status"]=="ready",saved()["validation"]
  frame.get_by_role("button",name="Fallback rules",exact=True).click()
  frame.get_by_text("Enable fallback rules",exact=True).click()
  frame.get_by_role("button",name="Add rule",exact=True).click()
  card=frame.locator(".rule-panel").nth(1)
  card.locator("input").first.fill("Timeout rule")
  card.get_by_role("button",name="Add condition",exact=True).click()
  second=card.locator(".rule-condition").nth(1)
  second.locator("select").select_option("exists")
  second.locator("input[type=text]").fill("#input")
  second.get_by_role("button",name="Test",exact=True).click()
  frame.get_by_text("Element found",exact=True).wait_for(timeout=10000)
  card.get_by_role("button",name="Add group",exact=True).click()
  group=card.locator(".rule-group").nth(1)
  group.locator(".rule-condition select").select_option("exists")
  group.locator(".rule-condition input[type=text]").fill("#nonexistent")
  group.get_by_text("NOT · Negate group",exact=True).click()
  card.get_by_text("Clear cookies and site data",exact=True).click()
  card.locator("input[placeholder='Error message']").fill("No reply in 6 seconds")
  frame.get_by_role("button",name="Save rules").click()
  frame.get_by_text("Fallback rules saved",exact=True).wait_for(timeout=15000)
  assert saved()["fallback"]["rules"][0]["groups"][1]["negate"]
  print("Studio AND/NOT rule creation, selector test, persistence: PASS",flush=True)
  frame.get_by_role("button",name="Studio settings",exact=True).click()
  frame.get_by_role("button",name="Allow site-data recovery").click()
  frame.get_by_text("Permission enabled",exact=True).wait_for(timeout=10000)
  print("Site-data permission in Studio settings: PASS",flush=True)
  site.evaluate("localStorage.setItem('testdata','keep');sessionStorage.setItem('sessiondata','keep');document.cookie='fixture=keep;path=/'")
  # Another native profile has independent browser storage.
  b2=p.chromium.connect_over_cdp(os.environ.get("WEBBRIDGE_TEST_CDP_SECOND","http://127.0.0.1:19498"));ctx2=b2.contexts[0]
  other=ctx2.pages[0];other.goto("http://127.0.0.1:8765/")
  other.evaluate("localStorage.setItem('other','keep');document.cookie='other=keep;path=/'")
  assert site.evaluate("localStorage.getItem('other')") is None
  assert other.evaluate("localStorage.getItem('testdata')") is None
  print("Two independent native Chromium profiles have isolated storage: PASS",flush=True)
  c2=api("api/clients",{"name":"Rules smoke second "+uuid.uuid4().hex[:8]})
  popup2=ctx2.new_page();popup2.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup2.locator("#address").fill(base);popup2.locator("#key").fill(c2["key"]);popup2.locator("#connect").click();popup2.locator("#status.connected").wait_for(timeout=15000)
  page.bring_to_front();page.reload();page.get_by_role("button",name="Profiles",exact=True).click()
  form=page.locator(".profile-form").first
  form.locator("select").nth(0).select_option(model)
  form.locator("input[placeholder=ecogpt-work]").fill(clone)
  form.locator("select").nth(1).select_option(c2["id"])
  form.get_by_role("button",name="Create profile",exact=True).click()
  page.get_by_text("Profile created. Open its tab and validate it in Studio.",exact=True).wait_for(timeout=15000)
  cp=next(m for m in api("api/models") if m["name"]==clone)
  assert cp["account_profile"] and cp["client_id"]==c2["id"] and not cp["fallback"]["enabled"]
  print("Account profile bound to independent Chrome client: PASS",flush=True)
  page.get_by_role("button",name="Playground",exact=True).first.click();page.locator("#pg-model").select_option(model)
  site.evaluate("document.querySelector('#send').onclick=()=>{document.body.dataset.sent='yes'}")
  page.get_by_role("textbox",name="Test message").fill("NO REPLY")
  start=time.monotonic();page.get_by_role("button",name="Send message").click()
  page.locator(".pg-error").get_by_text("No reply in 6 seconds",exact=False).wait_for(timeout=30000)
  assert time.monotonic()-start<20
  assert site.evaluate("localStorage.getItem('testdata')") is None
  assert site.evaluate("sessionStorage.getItem('sessiondata')") is None
  assert "fixture=" not in site.evaluate("document.cookie")
  assert other.evaluate("localStorage.getItem('other')")=="keep"
  assert "other=keep" in other.evaluate("document.cookie")
  print("6-second fallback rule clears only account A; account B retained: PASS",flush=True)
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
