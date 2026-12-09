import os,json,time,threading,urllib.request,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
token=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,credential=token):
 r=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+credential})
 with urllib.request.urlopen(r,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px;background:#edf2f7;color:#152235}textarea{width:440px;height:80px;display:block;margin:10px 0}button{padding:10px;margin:6px}article{background:white;padding:15px;margin:8px 0;width:440px;border-radius:8px}</style></head><body><h1>Navigation fixture</h1><div id="app"></div><script>
 const app=document.getElementById("app");
 let generation=0,mode=location.pathname==="/private"?"private":"normal";
 function old(){return JSON.parse(sessionStorage.getItem("messages")||"[]")}
 function store(rows){sessionStorage.setItem("messages",JSON.stringify(rows))}
 function render(){
  const home=location.pathname==="/";
  app.replaceChildren();
  if(home){app.innerHTML='<h2>Home</h2><textarea id="homePrompt"></textarea><button id="homeSend">Send home</button><button id="private">Private chat</button><button id="route">Change view</button>';
    document.getElementById("homeSend").onclick=()=>submit(true);
    document.getElementById("private").onclick=()=>{store([]);mode="private";history.pushState({}, "", "/private");render()};
    document.getElementById("route").onclick=()=>{history.pushState({}, "", "/chat/spa");render()};
  }else{
    app.innerHTML='<h2>'+ (mode==="private"?"Private conversation":"Chat")+'</h2><div id="messages"></div><textarea id="chatPrompt"></textarea><button id="chatSend">Send chat</button><button id="new">New chat</button><button id="reasoning">Reasoning effort</button><button id="stop" disabled>Stop generation</button>';
    for(const text of old()){const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.id="answer-"+crypto.randomUUID();a.innerHTML="<p></p><button>Copy</button>";a.querySelector("p").textContent=text;document.getElementById("messages").append(a)}
    document.getElementById("chatSend").onclick=()=>submit(false);
    document.getElementById("new").onclick=()=>{store([]);history.pushState({}, "", "/");render()};
  }
 }
 function submit(home){
   const text=document.querySelector("textarea").value.replace("Reply with exactly: ","");
   if(home){store([]);if(text==="PING-731"||text==="FULL NAV"){sessionStorage.setItem("pending",text);location.href="/chat/full";return}
      history.pushState({}, "", "/chat/spa");render()}
   else render(); // deliberately remount all previous assistant messages and composer
   stream(text);
 }
 function stream(text){
   const id=++generation,a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.id="answer-"+crypto.randomUUID();a.innerHTML="<p></p><button>Copy</button>";document.getElementById("messages").append(a);
   document.getElementById("stop").disabled=false;let i=0;const slow=text==="SLOW"?400:90,timer=setInterval(()=>{if(id!==generation){clearInterval(timer);return}a.querySelector("p").textContent=text.slice(0,++i);if(i>=text.length){clearInterval(timer);document.getElementById("stop").disabled=true;store([...old(),text])}},slow)
 }
 if(location.pathname==="/"){store([])}
 render();const pending=sessionStorage.getItem("pending");if(pending){sessionStorage.removeItem("pending");setTimeout(()=>stream(pending),700)}
 </script></body></html>'''
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(HTML.encode())
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
c=api("api/clients",{"name":"Navigation smoke test "+uuid.uuid4().hex[:8]})
model="nav-smoke-"+uuid.uuid4().hex[:8]
def wait(fn,pg,seconds=25):
 end=time.time()+seconds
 while time.time()<end:
  try:
   if fn():return
  except Exception:pass
  pg.wait_for_timeout(150)
 raise AssertionError("Condition not reached")
def request_async(path,body,key):
 result=[]
 def f():
  try:result.append(api(path,body,key))
  except Exception as e:result.append(e)
 t=threading.Thread(target=f);t.start();return t,result
def saved():return next(m for m in api("api/models") if m["name"]==model)
try:
 with sync_playwright() as p:
  b=p.chromium.connect_over_cdp(os.environ.get("WEBBRIDGE_TEST_CDP","http://127.0.0.1:19499"));ctx=b.contexts[0]
  site=ctx.new_page();site.set_viewport_size({"width":1440,"height":920});site.goto("http://127.0.0.1:8765/")
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup.locator("#address").fill(base);popup.locator("#key").fill(c["key"]);popup.locator("#connect").click();popup.locator("#status.connected").wait_for(timeout=15000)
  site.bring_to_front();popup.reload();wait(lambda:"127.0.0.1" in popup.locator("#site").inner_text(),popup);popup.locator("#allow").click()
  frame=site.frame_locator("iframe[title='WebBridge Studio']")
  frame.get_by_text("Create or edit a model").wait_for(timeout=15000)
  frame.get_by_placeholder("my-web-model").fill(model);frame.get_by_role("button",name="Create model from this website").click();frame.get_by_text("Element mapping",exact=True).wait_for(timeout=15000)
  def scope(value):frame.locator(".phase-row select").select_option(value)
  def capture(role,label,selector,hint=False):
   card=frame.locator(".element").filter(has_text=label)
   card.get_by_role("button",name="+ Hint" if hint else "Capture",exact=True).click()
   site.get_by_text("WebBridge · Select "+role.replace("_"," ")+" · Esc to cancel",exact=False).wait_for(timeout=10000)
   if selector=="#stop":
    site.locator(selector).hover();site.get_by_role("button",name="Select highlighted").click()
   else:site.locator(selector).click()
   wait(lambda:card.get_by_role("button",name="Recapture").is_visible() and "Tested" in card.inner_text(),site)
  scope("home");capture("input","Message input","#homePrompt");capture("send","Send button","#homeSend");capture("private_chat","Private chat","#private")
  # Route change during active capture must release hover and restore Studio.
  card=frame.locator(".element").filter(has_text="Message input");card.get_by_role("button",name="Recapture").click()
  site.get_by_text("WebBridge · Select input · Esc to cancel",exact=False).wait_for()
  site.evaluate("history.pushState({},'', '/chat/spa');render()")
  wait(lambda:frame.get_by_text("Page changed. Capture again on the current page.",exact=False).count()>0,site)
  assert site.locator("[data-webbridge-ui='capture']").count()==0
  scope("chat");capture("input","Message input","#chatPrompt",True);capture("send","Send button","#chatSend",True)
  site.locator("#chatPrompt").fill("MANUAL");site.locator("#chatSend").click();site.locator("article p").filter(has_text="MANUAL").wait_for(timeout=10000)
  card=frame.locator(".element").filter(has_text="Assistant response");card.get_by_role("button",name="Capture",exact=True).click()
  site.locator("#reasoning").click();assert site.locator("[data-webbridge-ui='capture']").count()==2
  site.locator("article p").last.click()
  wait(lambda:"Tested" in card.inner_text(),site)
  assert "MANUAL" in card.inner_text()
  assert "button" not in saved()["elements"]["response"]["selectors"][0]
  print("SPA navigation releases capture; phase hints; rejecting controls and response preview: PASS",flush=True)
  scope("chat");capture("stop","Stop generation","#stop")
  frame.locator(".phase-card input[type=checkbox]").nth(1).check()
  frame.locator(".phase-card select").nth(1).select_option("home")
  frame.get_by_role("button",name="Save conversation settings").click()
  wait(lambda:saved().get("session",{}).get("strategy")=="home",site)
  site.on("dialog",lambda d:d.accept())
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,75)
  assert saved()["status"]=="ready",saved()["validation"]
  frame.get_by_text("READY",exact=True).wait_for(timeout=15000)
  assert len(saved()["validation"])==2 and site.url.endswith("/chat/full"),saved()
  print("Home navigation, full-document navigation mid-validation, remounted responses and 2-turn validation: PASS",flush=True)
  k=api("api/keys",{"name":"Navigation smoke test "+model,"models":[model]})
  t,result=request_async("v1/chat/completions",{"model":model,"messages":[{"role":"user","content":"Private reply"}],"webbridge":{"private_chat":True}},k["key"])
  wait(lambda:not t.is_alive(),site,45)
  assert isinstance(result[0],dict) and result[0]["choices"][0]["message"]["content"]=="Private reply",result
  assert site.get_by_text("Private conversation",exact=True).is_visible()
  print("Private chat via home-only button (no normal-chat fallback): PASS",flush=True)
  # Verify the site's own private indicator before the next validation.
  scope("chat");capture("private_indicator","Private mode indicator","#app h2")
  frame.locator(".phase-card select").nth(1).select_option("private")
  frame.get_by_role("button",name="Save conversation settings").click()
  wait(lambda:saved()["session"]["strategy"]=="private",site)
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:saved()["status"] in ("ready","error"),site,75)
  assert saved()["status"]=="ready",saved()["validation"]
  assert site.get_by_text("Private conversation",exact=True).is_visible()
  print("Private indicator and two-turn private validation: PASS",flush=True)
  def sse():
   data={"model":model,"messages":[{"role":"user","content":"SSE sample"}],"stream":True}
   req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(data).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
   output=[];done=False
   with urllib.request.urlopen(req,timeout=140) as f:
    for line in f:
     line=line.decode().strip()
     if not line.startswith("data: "):continue
     value=line[6:]
     if value=="[DONE]":done=True;break
     item=json.loads(value);assert "error" not in item,item
     output.append(item["choices"][0]["delta"].get("content",""))
   assert done and "".join(output)=="SSE sample",output
   return True
  stream_result=[]
  def run_sse():
   try:stream_result.append(sse())
   except Exception as e:stream_result.append(e)
  stream_thread=threading.Thread(target=run_sse);stream_thread.start()
  wait(lambda:not stream_thread.is_alive(),site,45)
  assert stream_result==[True],stream_result
  print("Strict completion signal and real SSE with exact echo: PASS",flush=True)
  # Normal New Chat button captured on chat. Start a new conversation with configured button.
  scope("chat");capture("new_chat","New chat","#new")
  frame.locator(".phase-card select").nth(1).select_option("button")
  frame.get_by_role("button",name="Save conversation settings").click()
  wait(lambda:saved()["session"]["strategy"]=="button",site)
  frame.get_by_role("button",name="Run validation").click()
  wait(lambda:saved()["status"]=="validating",site)
  wait(lambda:site.url.endswith("/chat/full"),site,30)
  wait(lambda:frame.locator("#cancelValidation").is_visible(),site,15)
  frame.locator("#cancelValidation").click()
  wait(lambda:saved()["status"]=="draft",site,20)
  wait(lambda:frame.get_by_role("button",name="Run validation").is_enabled(),site,20)
  print("Validation cancellation returns UI and model to editable draft: PASS",flush=True)
  # After cancel, wait until website completes before retry; no automatic resubmit.
  api("api/keys/"+k["id"]+"/revoke",{})
  site.screenshot(path=os.environ.get("WEBBRIDGE_TEST_SCREENSHOT","studio-nav-v50.png"))
finally:
 api("api/clients/"+c["id"]+"/revoke",{})
