import os,json,time,threading,urllib.request,urllib.error,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
credential=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 req=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+credential,"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=140) as f:return json.loads(f.read())
HTML='''<!doctype html><html><head><style>body{font:16px system-ui;margin:45px}textarea{width:440px;height:80px;display:block;margin:10px 0}article{width:440px;padding:12px;background:#eee;margin:8px 0}button{padding:10px}</style></head><body><h1>Same URL fixture</h1><main><div id="messages"></div><div contenteditable="true" class="ProseMirror" data-testid="composer-input" id="input" style="border:1px solid #888;width:440px;min-height:80px;max-height:160px;overflow:auto;white-space:pre-wrap"><p>STALE_DRAFT</p><p>second stale line</p></div><div id="composer"><div id="send" class="send-original" aria-label="Send message" style="cursor:pointer;padding:10px;width:55px;height:40px"><svg width="20" height="20"><path d="M1 1L18 10L1 19Z"/></svg></div></div><div id="custom-new" style="cursor:pointer;width:100px;padding:10px"><span>New chat</span></div><div id="manual" style="width:100px;padding:10px">Manual control</div><button id="private">Private chat</button><span id="private-indicator" hidden>Private active</span></main><script>
let turns=0,privateMode=false;
const editor=document.querySelector("#input"),sendButton=document.querySelector("#send");
function logical(){
 function read(node){
  if(node.nodeType===3)return node.nodeValue;
  if(node.nodeType!==1)return "";
  if(node.tagName==="BR")return "\\n";
  if(node.childNodes.length===1&&node.firstChild.nodeName==="BR")return "";
  let out="",previous=false,seen=false;
  for(const child of node.childNodes){
   const block=child.nodeType===1&&["P","DIV"].includes(child.tagName);
   if(seen&&(block||previous))out+="\\n";
   out+=read(child);seen=true;previous=block;
  }
  return out;
 }
 return read(editor).replace(/\\u00a0/g," ");
}
// Fixture exposes the same Tiptap-style native transaction interface.
let transactionCount=0;
const schema={nodes:{paragraph:{create:(attrs,child)=>({text:child?.text||""})}},text:text=>({text})};
const view={dom:editor,dispatch(tr){
 transactionCount++;
 editor.replaceChildren(...tr.nodes.map(n=>{const p=document.createElement("p");if(n.text)p.textContent=n.text;else p.append(document.createElement("br"));return p}));
 editor.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}));
}};
Object.defineProperty(view,"state",{get(){return {schema,doc:{content:{size:logical().length}},tr:{replaceWith(from,to,nodes){return {nodes}}}}}});
editor.editor={view};
editor.dataset.pastes="0";
editor.addEventListener("paste",e=>{
 e.preventDefault();editor.dataset.pastes=String(Number(editor.dataset.pastes)+1);
 document.body.dataset.attachment="yes";editor.replaceChildren();
});
let mutatePending=false;
editor.addEventListener("input",e=>{
 if(logical()==="MUTATE_AFTER_PASTE"&&!mutatePending){
   mutatePending=true;sendButton.setAttribute("aria-disabled","true");
   setTimeout(()=>{editor.textContent="CHANGED";sendButton.setAttribute("aria-disabled","false")},200);
 }
});
document.querySelector("#private").onclick=()=>{privateMode=true;document.querySelector("#private-indicator").hidden=false;document.querySelector("#private").hidden=true;document.querySelector("#messages").replaceChildren();turns=0};
document.querySelector("#send").onclick=()=>{
 if(editor.dataset.pastes!=="0"||document.body.dataset.attachment)throw Error("Paste converted to attachment");
 const field=document.querySelector("#input"), raw=logical();if(raw.startsWith("LONG_TEST")&&transactionCount!==1)throw Error("Expected one editor transaction");const text=raw.startsWith("Reply with exactly: ")?raw.replace("Reply with exactly: ",""):raw.startsWith("LONG_TEST")?"LONG:"+raw.length+":"+raw.split("\\n").length:(privateMode?"private":"normal")+":"+(++turns)+":"+raw;field.innerHTML="<p>RESTORED_DRAFT</p>";
 const user=document.createElement("article");user.dataset.messageAuthorRole="user";user.textContent="User: "+text;document.querySelector("#messages").append(user);
 const a=document.createElement("article");a.dataset.messageAuthorRole="assistant";a.innerHTML="<p class=sharedtext></p>";document.querySelector("#messages").append(a);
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
c=api("api/clients",{"name":"Hash smoke "+uuid.uuid4().hex[:8]})
model="hash-smoke-"+uuid.uuid4().hex[:8]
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
  popup.locator("#checkUpdate").click();popup.get_by_text("You are up to date.",exact=True).wait_for(timeout=10000)
  print("Popup version check uses deployed ZIP version: PASS",flush=True)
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
  k=api("api/keys",{"name":"TTL smoke","models":[model]})
  try:
   page.bring_to_front();page.reload();page.get_by_role("button",name="Browser clients",exact=False).click()
   row=page.locator("tr").filter(has_text=c["name"])
   row.locator("input[name=ttl]").fill("3")
   row.get_by_role("button",name="Save",exact=True).click()
   wait(lambda:next(x for x in api("api/clients") if x["id"]==c["id"])["tab_ttl_seconds"]==3,page)
   print("Per-device TTL saved from dashboard: PASS",flush=True)
   def chat(msg,cid,stream=False,history=None):
    body={"model":model,"messages":history or [{"role":"user","content":msg}],"webbridge":{"conversation_id":cid,"new_chat":True},"stream":stream}
    req=urllib.request.Request(base+"v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+k["key"]})
    with urllib.request.urlopen(req,timeout=140) as f:
     if not stream:return json.loads(f.read())["choices"][0]["message"]["content"]
     result=[];done=False;times=[]
     for line in f:
      line=line.decode().strip()
      if not line.startswith("data: "):continue
      value=line[6:]
      if value=="[DONE]":done=True;break
      j=json.loads(value);assert "error" not in j,j
      part=j["choices"][0]["delta"].get("content","")
      if part:result.append(part);times.append(time.monotonic())
     assert done
     assert len(result)>=2 and times[-1]-times[0]>.4 and time.monotonic()-times[0]>2,(result,times)
     print("Live SSE chunks:",len(result),"first content before completion:",round(time.monotonic()-times[0],2),"seconds",flush=True)
     return "".join(result)
   # Disable expiry briefly to verify replacement in a reused conversation.
   api("api/clients/"+c["id"]+"/settings",{"tab_ttl_seconds":0},method="PUT")
   first=chat("first","draft-a")
   assert first=="normal:1:first",repr(first)
   second=chat("second","draft-a")
   assert second=="normal:2:second",repr(second)
   print("One-shot text insertion replaces existing drafts in consecutive API turns: PASS",flush=True)
   api("api/clients/"+c["id"]+"/settings",{"tab_ttl_seconds":3},method="PUT")
   wait(lambda:not any(x!=site and x.url.startswith("http://localhost:8765") for x in ctx.pages),page,15)
   prompt="LONG_TEST\n"+("  abcdefghijklmnopqrstuvwxyz  0123456789\n\n"*1000)+"END"
   assert len(prompt)>40000
   start=time.monotonic()
   answer=chat(prompt,"long-a")
   assert answer=="LONG:"+str(len(prompt))+":"+str(len(prompt.split("\n"))),repr(answer)
   assert time.monotonic()-start>3
   print("Long multiline input completed in one editor transaction, zero paste events, TTL protection: PASS",flush=True)
   page.wait_for_timeout(300)
   assert any(x!=site and x.url.startswith("http://localhost:8765") for x in ctx.pages)
   wait(lambda:not any(x!=site and x.url.startswith("http://localhost:8765") for x in ctx.pages),page,15)
   print("Successful background tab expired: PASS",flush=True)
   try:chat("MUTATE_AFTER_PASTE","mutated-a");raise AssertionError("Expected pre-click failure")
   except urllib.error.HTTPError as e:
    err=json.loads(e.read());assert "Composer text changed before submission; message not sent" in err["detail"],err
   page.wait_for_timeout(150)
   tabs=[x for x in ctx.pages if x!=site and x.url.startswith("http://localhost:8765")]
   assert len(tabs)==1,tabs
   assert tabs[0].locator("article[data-message-author-role=user]").count()==0
   start=time.monotonic()
   wait(lambda:not any(x!=site and x.url.startswith("http://localhost:8765") for x in ctx.pages),page,12)
   assert time.monotonic()-start<10
   assert not site.is_closed() and not page.is_closed()
   print("Changed composer rejected without sending; pre-click failure tab closed within TTL: PASS",flush=True)
   events=[e for e in api("api/events") if e["stage"]=="conversation.expired"]
   assert len(events)>=2,events
  finally:api("api/keys/"+k["id"],method="DELETE")
finally:
 time.sleep(2)
 for path in ["api/models/"+clone,"api/models/"+model,"api/clients/"+c["id"],"api/clients/"+c2["id"] if c2 else None]:
  if not path:continue
  try:api(path,method="DELETE")
  except Exception:pass
