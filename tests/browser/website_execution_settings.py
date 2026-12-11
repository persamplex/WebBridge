"""Built dashboard in real Chromium; mock API, no production mutations."""
import json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path("/dist")
records={"global:global":{"execution":{"context_budget_chars":50000}},"model:strong":{"health":{"timeout_seconds":45}}}
rev=1
defaults={"execution":{"context_budget_chars":0,"reuse_page_context":True,"context_refresh_turns":4,"auto_repair":True,"repair_attempts":2,"activity_summaries":True},"health":{"timeout_seconds":None},"fallback":{"enabled":False,"rules":[],"fatal_indicators":[]},"recovery":{"enabled":False},"failover":{"enabled":True},"idle_tabs":{"ttl_seconds":0}}
topo={"health":{},"devices":[{"id":"d","name":"Laptop","status":"connected","websites":[{"id":"w","origin":"https://fixture.test","profiles":[{"id":"p","name":"fixture","configuration_status":"draft","models":[{"id":"legacy","api_id":"fixture","configuration_status":"draft","default":True},{"id":"light","api_id":"fixture/light","configuration_status":"ready"},{"id":"strong","api_id":"fixture/strong","configuration_status":"ready"}]}]}]}]}
def effective(path,skip=False):
    from copy import deepcopy
    val=deepcopy(defaults);sources={k:{f:"default" for f in v} for k,v in val.items()}
    keys=["global:global","device:d","website:w","profile:p",path] if path.startswith("model:") else ["global:global","device:d","website:w","profile:p"]
    if path not in keys:keys.append(path)
    keys=list(dict.fromkeys(keys));keys=keys[:keys.index(path)+1]
    if skip:keys=keys[:-1]
    for key in keys:
        for section,fields in records.get(key,{}).items():
            val[section].update(fields)
            sources[section].update({k:key.split(":")[0] for k in fields})
    return val,sources
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 page=b.new_page(viewport={"width":1440,"height":920});page.set_default_timeout(12000)
 errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
 page.add_init_script("localStorage.setItem('wb_page','sites');localStorage.setItem('wb_language','en')")
 def handler(r):
    global rev
    path=r.request.url.split("localhost",1)[1].split("?")[0]
    if not path.startswith("/api/"):
        file=root/(path.lstrip("/") or "index.html")
        if not file.exists():r.fulfill(status=404,body="missing");return
        r.fulfill(status=200,content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",body=file.read_bytes());return
    if path=="/api/auth/session":result={"authenticated":True}
    elif path=="/api/topology":result=topo
    elif path=="/api/smart-engine":result={}
    elif path=="/api/rule-recovery/scan":result={"status":"idle"}
    elif path=="/api/policies":result={"revision":rev,"defaults":defaults,"overrides":records}
    elif path.startswith("/api/policies/"):
        scope,key=path.split("/")[-2:];k=scope+":"+key
        if r.request.method=="PUT":
            body=r.request.post_data_json;assert body["revision"]==rev
            records[k]=body["overrides"];rev+=1
        val,sources=effective(k);inherited,inherit_sources=effective(k,True)
        result={"revision":rev,"effective":val,"sources":sources,"overrides":records.get(k,{}),"execution_inherited":inherited["execution"],"execution_inherited_sources":inherit_sources["execution"],"execution_limits":{"automatic_budget":50000,"browser_limit":200000}}
    else:result=[]
    r.fulfill(status=200,content_type="application/json",body=json.dumps(result))
 page.route("http://localhost/**",handler);page.goto("http://localhost/")
 page.get_by_role("heading",name="Website control plane").wait_for()
 page.locator(".wb-tree-node").filter(has_text="fixture/strong").click()
 page.locator(".wb-destination-title h3").get_by_text("fixture/strong",exact=True).wait_for()
 field=page.locator(".wb-policy-field").filter(has=page.get_by_text("Prompt budget (characters)",exact=True))
 field.get_by_text("50,000 chars",exact=True).wait_for()
 field.get_by_role("button",name="Override",exact=True).click()
 field.get_by_role("button",name="200k",exact=True).click()
 assert field.get_by_role("spinbutton").input_value()=="200000"
 page.get_by_role("button",name="Save policy",exact=True).click()
 page.wait_for_function("()=>document.querySelector('.wb-save-state')?.textContent==='All changes saved'")
 assert records["model:strong"]["execution"]["context_budget_chars"]==200000 and records["model:strong"]["health"]["timeout_seconds"]==45
 page.get_by_role("button",name="Reset section",exact=True).click()
 field.get_by_text("50,000 chars",exact=True).wait_for()
 page.get_by_role("button",name="Save policy",exact=True).click()
 page.wait_for_function("()=>document.querySelector('.wb-save-state')?.textContent==='All changes saved'")
 assert "execution" not in records["model:strong"] and records["model:strong"]["health"]["timeout_seconds"]==45
 page.get_by_role("button",name="Idle tabs",exact=True).click()
 page.get_by_text("Idle tab TTL (seconds; 0 = disabled)",exact=True).wait_for()
 page.get_by_role("button",name="Recovery",exact=True).click()
 page.locator(".wb-section-intro").get_by_role("heading",name="Recovery").wait_for()
 assert errors==[],errors
 page.screenshot(path="/tmp/website-execution-settings.png")
 print("PASS built dashboard: model selection, budget override/preset/save/reset, preserved health, idle and recovery tabs, no browser errors")
 b.close()
