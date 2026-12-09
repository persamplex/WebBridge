import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><textarea data-testid="composer-input" id="input"></textarea><div id="composer"><div id="send" class="send-original" aria-label="Send message" style="cursor:pointer;padding:10px;width:55px;height:40px"><svg width="20" height="20"><path d="M1 1L18 10L1 19Z"/></svg></div></div><div id="custom-new" style="cursor:pointer;width:100px;padding:10px"><span>New chat</span></div><div id="manual" style="width:100px;padding:10px">Manual control</div><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span></main><script>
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
c=api("api/clients",{"name":"Adaptive smoke "+uuid.uuid4().hex[:8]})
model="adaptive-smoke-"+uuid.uuid4().hex[:8]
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
  capture("new_chat","New chat","#custom-new span")
  assert saved()["elements"]["new_chat"]["custom_control"]
  card=frame.locator(".element").filter(has_text="Private chat")
  card.get_by_role("button",name="Capture custom control",exact=True).click()
  site.get_by_text("WebBridge · Select ",exact=False).wait_for(timeout=10000)
  site.locator("#manual").click()
  wait(lambda:saved()["elements"].get("private_chat",{}).get("custom_control") is True,site)
  print("Custom clickable div and explicit manual control capture: PASS",flush=True)
  site.locator("#input").fill("Reply with exactly: Manual sample");site.locator("#send").click();site.locator("article[data-message-author-role=assistant] p").get_by_text("Manual sample",exact=True).wait_for()
  capture("response","Assistant response","article[data-message-author-role=assistant] p")
  sendcard=frame.locator(".element").filter(has_text="Send button")
  sendcard.get_by_label("Detection sensitivity").select_option("high")
  wait(lambda:saved()["elements"]["send"].get("detection")=="high",site)
  assert saved()["elements"]["send"]["signature"]["icon"]
  # Replace the tag, id, label and classes. Only the exact icon and saved parent remain.
  site.evaluate("""() => {const old=document.querySelector('#send'); const next=document.createElement('button');next.id='send-new';next.className='changed';next.innerHTML=old.innerHTML;next.onclick=old.onclick;old.replaceWith(next)}""")
  sendcard.get_by_role("button",name="Test",exact=True).first.click()
  sendcard.get_by_text("Adaptive match",exact=False).wait_for(timeout=10000)
  print("High sensitivity recognizes changed tag, id and class by icon and ancestor: PASS",flush=True)
  site.evaluate("""() => {const e=document.querySelector('#send-new');const other=e.cloneNode(true);other.id='duplicate';e.after(other)}""")
  sendcard.get_by_role("button",name="Test",exact=True).first.click()
  sendcard.get_by_text("Adaptive detection ambiguous",exact=False).wait_for(timeout=10000)
  site.locator("#duplicate").evaluate("e=>e.remove()")
  print("Ambiguous adaptive targets rejected: PASS",flush=True)
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,40)
  assert saved()["status"]=="ready",saved()["validation"]
  print("Model validated without a New chat control: PASS",flush=True)
  # Public API uses the same detector on fresh tabs. Verify the normal request still works.
  k=api("api/keys",{"name":"adaptive smoke","models":[model]})
  try:
   body={"model":model,"messages":[{"role":"user","content":"first"}],"webbridge":{"conversation_id":"adaptive-a","new_chat":True}}
   req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
   with urllib.request.urlopen(req,timeout=140) as f:assert json.loads(f.read())["choices"][0]["message"]["content"]=="normal:1:first"
   print("Public API sends with custom control: PASS",flush=True)
  finally:api("api/keys/"+k["id"],method="DELETE")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
