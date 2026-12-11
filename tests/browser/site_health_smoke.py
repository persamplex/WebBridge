"""Fresh-tab health checks and decisive indicators in a disposable Chromium profile.
Run with WEBBRIDGE_HEALTH_TEST_EXTENSION and a separate local test server.
Never point this fixture at production.
"""
import json,os,shutil,subprocess,tempfile,threading,time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import urllib.request,urllib.error
from playwright.sync_api import sync_playwright
BASE="http://127.0.0.1:19694"
SITE="http://127.0.0.1:19695/"
TOKEN="health-fixture-test-admin-token-only-0123456789"
EXT=os.environ["WEBBRIDGE_HEALTH_TEST_EXTENSION"]
MODE="healthy"
loads=0
HTML="""<!doctype html><meta charset=utf-8><style>body{padding:30px}textarea{width:300px;height:60px}</style>
<div id="messages"></div><textarea id="input"></textarea><button id="send">Send</button>
<script>
document.querySelector('#send').onclick=()=>{
 const input=document.querySelector('#input'), value=input.value;
 fetch('/submitted',{method:'POST',body:'fixture'});
 const u=document.createElement('article');u.dataset.messageAuthorRole='user';u.textContent=value;document.querySelector('#messages').append(u);
 const a=document.createElement('article');a.dataset.messageAuthorRole='assistant';const p=document.createElement('p');p.textContent=value.startsWith('Reply with exactly: ')?value.slice(20):'fixture:'+value;a.append(p);document.querySelector('#messages').append(a);input.value='';
}
</script>"""
submissions=0
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        global loads
        loads+=1
        extra=('<script>setTimeout(()=>{let e=document.createElement("div");e.id="ready";e.textContent="Ready";document.body.append(e)},700)</script>' if MODE=="healthy" else '<div id="quota">Quota exceeded</div>' if MODE=="fatal" else '')
        self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.end_headers();self.wfile.write((HTML+extra).encode())
    def do_POST(self):
        global submissions
        submissions+=1
        self.send_response(204);self.end_headers()
    def log_message(self,*a):pass
def api(path,body=None,token=TOKEN,method=None):
    req=urllib.request.Request(BASE+path,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+token},method=method)
    with urllib.request.urlopen(req,timeout=100) as r:return json.load(r)
def wait(fn,timeout=25):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            v=fn()
            if v:return v
        except Exception:pass
        time.sleep(.2)
    raise AssertionError("Condition not reached")
server=ThreadingHTTPServer(("127.0.0.1",19695),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
profile=tempfile.mkdtemp(prefix="wb-health-chromium-")
proc=subprocess.Popen(["chromium","--headless=new","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=19696","--user-data-dir="+profile,"--disable-extensions-except="+EXT,"--load-extension="+EXT,"about:blank"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    wait(lambda:api("/health"))
    client=api("/api/clients",{"name":"Isolated health test"})
    with sync_playwright() as p:
        wait(lambda:urllib.request.urlopen("http://127.0.0.1:19696/json/version",timeout=1))
        browser=p.chromium.connect_over_cdp("http://127.0.0.1:19696");ctx=browser.contexts[0]
        worker=wait(lambda:next((w for w in ctx.service_workers if w.url.endswith("/worker.js")),None))
        worker.evaluate("(v)=>chrome.storage.local.set(v)",{"address":BASE,"key":client["key"],"enabled":True})
        worker.evaluate("()=>connect()")
        wait(lambda:worker.evaluate("()=>state.status==='connected'"))
        elements={r:{"role":r,"tag":tag,"selectors":[sel],"phase":"any"} for r,tag,sel in [("input","textarea","#input"),("send","button","#send"),("response","p","article[data-message-author-role=assistant] p")]}
        model=api("/api/models/import",{"name":"health-fixture","url":SITE,"client_id":client["id"],"elements":elements,"session":{"home_url":SITE,"strategy":"home","quiet_seconds":3,"strict_completion":False}})
        api("/api/models/health-fixture/open",{})
        model=api("/api/models/health-fixture/validate",{})
        assert model["status"]=="ready",model.get("validation")
        def save(enabled):
            global model
            fallback={"enabled":True,"rules":[],"fatal_indicators":[{"name":"Quota","selector":"#quota","error":"Quota exceeded"}],"site_health":{"enabled":enabled,"interval_seconds":30,"timeout_seconds":5,"require_send":True,"indicators":[{"name":"Ready marker","selector":"#ready"}]}}
            model=worker.evaluate("(d)=>studioRequest('fallback',d)",{"name":model["name"],"version":model["version"],"fallback":fallback})
        def check():
            return worker.evaluate("(d)=>studioRequest('site_health_now',d)",{"name":model["name"],"version":model["version"]})
        save(False)
        before=worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>t.id)")
        sent=submissions
        row=check()
        assert row["status"]=="ready" and row["elements"]["indicator_1"]=="available" and row["elapsed_ms"]>=500,row
        assert set(worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>t.id)"))==set(before)
        print("Fresh-tab readiness, delayed required element, cleanup: PASS",flush=True)
        MODE="missing"
        row=check()
        assert row["status"]=="failed" and row["reason"]=="elements_missing" and row["elements"]["indicator_1"]=="missing",row
        print("Required element timeout: PASS",flush=True)
        MODE="fatal"
        row=check()
        assert row["status"]=="failed" and row["reason"]=="fatal_indicator" and row["indicator"]=="Quota",row
        key=api("/api/keys",{"name":"Health fixture API","models":[model["name"]]})["key"]
        try:
            api("/v1/chat/completions",{"model":model["name"],"messages":[{"role":"user","content":"must not send"}],"webbridge":{"conversation_id":"fatal-probe"}},token=key)
            raise AssertionError("Definite error failed to block submission")
        except urllib.error.HTTPError as e:
            body=e.read().decode();assert e.code==409 and "Quota exceeded" in body,(e.code,body)
        assert submissions==sent,(submissions,sent)
        print("Definite error on fresh tab and API pre-send; no submissions: PASS",flush=True)
        MODE="healthy";save(True)
        def periodic(status):
            h=api("/api/smart-engine/metrics")["health"].get(model["name"],{})
            return h if h.get("source")=="fresh_tab" and h.get("status")==status else None
        first=wait(lambda:periodic("ready"),20)
        MODE="missing"
        second=wait(lambda:periodic("failed"),50)
        assert second["checked_at"]>first["checked_at"] and second["reason"]=="elements_missing",second
        assert submissions==sent
        print("Periodic repeat at configured interval and health metrics: PASS",flush=True)
        save(False)
        # Verify the actual redesigned Studio renders and keeps saved settings.
        tab_id=worker.evaluate("(p)=>chrome.storage.session.get('profile_'+p).then(x=>x['profile_'+p])",model["profile"])
        worker.evaluate("(id)=>launchStudio(id)",tab_id)
        page=next(x for x in ctx.pages if x.url.startswith(SITE) and any(f.url.startswith("chrome-extension://") for f in x.frames))
        frame=wait(lambda:next((f for f in page.frames if "studio.html" in f.url),None))
        frame.get_by_role("button",name="Fallback rules",exact=True).click(timeout=10000)
        frame.get_by_text("Periodic site health",exact=True).wait_for(timeout=10000)
        frame.get_by_text("Definite error detection",exact=True).wait_for(timeout=10000)
        frame.get_by_text("Conditional rules",exact=True).first.wait_for(timeout=10000)
        assert frame.get_by_role("button",name="Check saved settings now",exact=True).count()==1
        print("Redesigned Studio rule panels: PASS",flush=True)
finally:
    proc.terminate()
    try:proc.wait(timeout=10)
    except subprocess.TimeoutExpired:proc.kill();proc.wait()
    shutil.rmtree(profile,ignore_errors=True)
    server.shutdown();server.server_close()
