"""Isolated real Chromium benchmark and Smart Engine API end-to-end smoke.

Run only against a disposable localhost test server/database and extension.
No production credentials, cookies, or browser profiles are used.
"""
import json, os, sys, time, threading, tempfile, subprocess, shutil, uuid, math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.request, urllib.error
from playwright.sync_api import sync_playwright
BASE=os.environ.get("WB_SMART_TEST_BASE","http://127.0.0.1:19690")
TOKEN="smart-engine-local-fixture-admin-01234567890123456789"
EXT=os.environ["WB_SMART_TEST_EXTENSION"]
SMART=os.environ.get("WB_SMART_TEST_MODE")=="smart"
PORTS=(19691,19692)
HTML='''<!doctype html><meta charset=utf-8><style>body{margin:40px}textarea{width:400px;height:80px}article{padding:10px}</style>
<div id="messages"></div><textarea id="input"></textarea><button id="send">Send</button>
<script>let turns=0;const q=s=>document.querySelector(s);
q('#send').onclick=()=>{let raw=q('#input').value;q('#input').value='';let text=raw.startsWith('Reply with exactly: ')?raw.slice(20):'fixture:'+location.port+':'+(++turns)+':'+raw;let u=document.createElement('article');u.dataset.messageAuthorRole='user';u.textContent=raw;q('#messages').append(u);let a=document.createElement('article');a.dataset.messageAuthorRole='assistant';a.innerHTML='<p></p>';q('#messages').append(a);let i=0;const timer=setInterval(()=>{a.firstChild.textContent=text.slice(0,i+=6);if(i>=text.length)clearInterval(timer)},80);};
</script>'''
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.end_headers();self.wfile.write(HTML.encode())
    def log_message(self,*a):pass
def api(path,body=None,method=None,token=TOKEN):
    req=urllib.request.Request(BASE+path,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+token},method=method)
    with urllib.request.urlopen(req,timeout=100) as r:return json.load(r)
def wait(fn,timeout=25):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            v=fn()
            if v:return v
        except Exception:pass
        time.sleep(.15)
    raise AssertionError("Condition not reached")
def chat(model,cid,prompt,token,stream=False):
    body={"model":model,"messages":[{"role":"user","content":prompt}],"stream":stream,"webbridge":{"conversation_id":cid,"activity_summaries":False,"history_mode":"append"}}
    req=urllib.request.Request(BASE+"/v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Authorization":"Bearer "+token})
    start=time.monotonic();ttft=None
    with urllib.request.urlopen(req,timeout=100) as r:
        if not stream:
            obj=json.load(r);assert obj["model"]==model,obj
            return obj["choices"][0]["message"]["content"],round((time.monotonic()-start)*1000),None
        chunks=[];done=False
        for line in r:
            line=line.decode().strip()
            if not line.startswith("data: "):continue
            if line[6:]=="[DONE]":done=True;break
            obj=json.loads(line[6:]);assert "error" not in obj,obj;assert obj["model"]==model
            part=(obj.get("choices") or [{}])[0].get("delta",{}).get("content")
            if part:
                if ttft is None:ttft=round((time.monotonic()-start)*1000)
                chunks.append(part)
        assert done and chunks
        return "".join(chunks),round((time.monotonic()-start)*1000),ttft
servers=[ThreadingHTTPServer(("127.0.0.1",p),Handler) for p in PORTS]
for server in servers:threading.Thread(target=server.serve_forever,daemon=True).start()
profile=tempfile.mkdtemp(prefix="wb-smart-chromium-")
proc=subprocess.Popen(["chromium","--headless=new","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=19693","--user-data-dir="+profile,"--disable-extensions-except="+EXT,"--load-extension="+EXT,"about:blank"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    wait(lambda:api("/health"))
    client=api("/api/clients",{"name":"Smart E2E isolated browser"})
    with sync_playwright() as p:
        wait(lambda:urllib.request.urlopen("http://127.0.0.1:19693/json/version",timeout=1))
        b=p.chromium.connect_over_cdp("http://127.0.0.1:19693");ctx=b.contexts[0]
        worker=wait(lambda:next((w for w in ctx.service_workers if w.url.endswith("/worker.js")),None))
        worker.evaluate("(v)=>chrome.storage.local.set(v)",{"address":BASE,"key":client["key"],"enabled":True})
        worker.evaluate("()=>connect()")
        wait(lambda:worker.evaluate("()=>state.status==='connected'"))
        print("Chromium connected",flush=True)
        elements={r:{"role":r,"tag":tag,"selectors":[sel],"phase":"any"} for r,tag,sel in [("input","textarea","#input"),("send","button","#send"),("response","p","article[data-message-author-role=assistant] p")]}
        def setup_model(name,port):
            site=f"http://127.0.0.1:{port}/"
            m=api("/api/models/import",{"name":name,"url":site,"client_id":client["id"],"elements":elements,"session":{"home_url":site,"strategy":"home","quiet_seconds":3,"strict_completion":False}})
            api("/api/models/"+name+"/open",{});v=api("/api/models/"+name+"/validate",{})
            assert v["status"]=="ready",v.get("validation")
        setup_model("smart-a",PORTS[0])
        key=api("/api/keys",{"name":"Benchmark physical","models":["smart-a"]})["key"]
        lat=[];first=[]
        for i in range(3):
            prompt="identical benchmark payload "+str(i)
            answer,ms,ttft=chat("smart-a","bench-"+str(i),prompt,key,True)
            assert prompt in answer,answer
            lat.append(ms);first.append(ttft)
        print("BENCHMARK "+json.dumps({"mode":"after" if SMART else "before","latency_ms":lat,"ttft_ms":first}),flush=True)
        if SMART:
            setup_model("smart-b",PORTS[1])
            cfg=api("/api/smart-engine")
            assert not cfg["routing"] and not cfg["smart_queue"]
            cfg.update(routing=True,smart_queue=True,circuit_breaker=True,incident_center=True,resource_manager=True,browser_tab_limit=30,groups=[{"id":"fixture","strategy":"round_robin","members":[{"model":"smart-a"},{"model":"smart-b"}]}])
            cfg=api("/api/smart-engine",cfg,"PUT")
            virtual=api("/api/keys",{"name":"Scoped virtual","models":["virtual/fixture","smart-a","smart-b"]})["key"]
            one,_,_=chat("virtual/fixture","route-one","one",virtual)
            two,_,_=chat("virtual/fixture","route-two","two",virtual,True)
            again,_,_=chat("virtual/fixture","route-one","again",virtual)
            assert "19691:1:one" in one,one
            assert "19692:1:two" in two,two
            assert "19691:2:again" in again,again
            scoped=api("/api/keys",{"name":"Restricted virtual","models":["virtual/fixture","smart-a"]})["key"]
            only,_,_=chat("virtual/fixture","route-one","isolated",scoped)
            assert "19691:1:isolated" in only,only
            metrics=api("/api/smart-engine/metrics")
            assert metrics["routing_distribution"].get("smart-a")==3 and metrics["routing_distribution"].get("smart-b")==1,metrics["routing_distribution"]
            assert metrics["api_execution_latency_ms"]["samples"]>=7
            assert metrics["ttft_ms"]["samples"]>=4
            print("Virtual routing, SSE, caller isolation, affinity and measured metrics: PASS",flush=True)
            # Cap new automated tabs without closing any existing tab.
            before=worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>t.id)")
            cfg["browser_tab_limit"]=len(before)
            cfg=api("/api/smart-engine",cfg,"PUT")
            wait(lambda:worker.evaluate("()=>smartTabLimit") == len(before))
            try:
                chat("smart-a","blocked-by-cap","must not submit",key)
                raise AssertionError("Resource cap did not block new tab")
            except urllib.error.HTTPError as e:
                assert e.code==409,e.code
            after=worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>t.id)")
            assert set(before)==set(after)
            print("Resource cap, no tab closure, no replay: PASS",flush=True)
finally:
    proc.terminate()
    try:proc.wait(timeout=10)
    except subprocess.TimeoutExpired:proc.kill();proc.wait()
    shutil.rmtree(profile,ignore_errors=True)
    for server in servers:server.shutdown();server.server_close()
