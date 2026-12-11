"""Built repair dashboard setup gate and controls, with deterministic fixture API."""
import json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path("/dist")
config={"enabled":False,"primary":"","fallback":"auto","optimization":False,"revision":0}
agent={"id":"model:fixture/default","label":"Fixture","kind":"internal","available":True,"ready":False,"reason":"not_tested","next_test":0}
rows=[{"id":"incident-1","target":"fixture/default","scope":"model","scope_id":"model-1","status":"Waiting for Repair Agent","count":300,"codes":{"response_missing":300},"reason":"no_independent_verified_agent","updated":1796984000,"timeline":[]}]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);page=b.new_page(viewport={"width":1440,"height":920});page.set_default_timeout(12000)
 errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
 page.add_init_script("localStorage.setItem('wb_page','autorepair');localStorage.setItem('wb_language','en')")
 def handler(r):
    path=r.request.url.split("localhost",1)[1].split("?")[0]
    if not path.startswith("/api/"):
        file=root/(path.lstrip("/") or "index.html")
        if not file.exists():r.fulfill(status=404,body="missing");return
        r.fulfill(status=200,content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",body=file.read_bytes());return
    if path=="/api/auth/session":result={"authenticated":True}
    elif path=="/api/auto-repair/test":agent.update(ready=True,reason="connection_tool_call_and_result_verified");result={"passed":True}
    elif path=="/api/auto-repair":
        if r.request.method=="PUT":
            assert agent["ready"];config.update(r.request.post_data_json);config["revision"]+=1
        result={"config":config,"status":"Ready" if config["enabled"] else "Setup Required","operational":config["enabled"],"agents":[agent],"incidents":rows,"targets":[],"busy":False}
    else:result=[]
    r.fulfill(status=200,content_type="application/json",body=json.dumps(result))
 page.route("http://localhost/**",handler);page.goto("http://localhost/")
 page.get_by_role("heading",name="Repair readiness").wait_for()
 enable=page.get_by_role("button",name="Enable Auto Repair",exact=True)
 assert not enable.is_enabled()
 page.get_by_label("1. Primary repair agent").select_option(agent["id"])
 assert not enable.is_enabled()
 page.get_by_role("button",name="Test capabilities").click()
 page.wait_for_function("()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Enable Auto Repair'&&!b.disabled)")
 enable.click();page.get_by_role("button",name="Disable Auto Repair",exact=True).wait_for()
 page.get_by_role("button",name="Inspect",exact=True).click()
 page.get_by_role("heading",name="Timeline",exact=True).wait_for()
 assert errors==[],errors
 print("PASS built Chromium dashboard: setup gate, verified agent test, enable control, waiting incident and details")
 b.close()
