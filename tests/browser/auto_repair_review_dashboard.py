"""Actual built dashboard, bilingual and responsive, fixture API only."""
import json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path("/dist");screens=Path("/screens")
config={"enabled":False,"primary":"","fallback":"auto","optimization":False,"revision":0}
agents=[{"id":"model:fixture/default","label":"Fixture / default","kind":"internal","available":True,"ready":False,"reason":"invalid_tool_call","next_test":0,"stages":{"connection":{"status":"passed"},"tool_calling":{"status":"failed"}}},{"id":"model:backup/default","label":"Backup / default","kind":"internal","available":True,"ready":False,"reason":"not_tested","next_test":0}]
providers=[]
rows=[{"id":"incident-1","target":"fixture/default","scope":"model","scope_id":"model-1","status":"Waiting for Rules","count":300,"codes":{"locator_missing":300},"reason":"rule_installed_awaiting_actual_recovery","updated":1796984000,"timeline":[{"at":1796984000,"status":"Validating","reason":"rule_observation_replay_passed"}],"change":{"kind":"rule","rule_name":"AI repair: Composer failure","before_rules":[],"after_rules":[{"name":"AI repair: Composer failure","trigger":"send_failed","actions":["reload"],"groups":[]}]},"tests":[{"status":"ready","reason":"exact_response_verified"}]}]
def snapshot():
 return {"config":config,"status":"Ready" if config["enabled"] else "Setup Required","operational":config["enabled"],"agents":agents,"incidents":rows,"targets":[{"name":"fixture/default","model_id":"model-1"}],"providers":providers,"busy":False}
def handler(r):
 path=r.request.url.split("localhost",1)[1].split("?")[0]
 if not path.startswith("/api/"):
    f=root/(path.lstrip("/") or "index.html")
    if not f.exists():r.fulfill(status=404,body="missing");return
    r.fulfill(status=200,content_type=mimetypes.guess_type(f.name)[0] or "application/octet-stream",body=f.read_bytes());return
 if path=="/api/auth/session":result={"authenticated":True}
 elif path=="/api/auto-repair/test":
    a=next(x for x in agents if x["id"]==r.request.post_data_json["agent"]);a.update(ready=True,reason="connection_tool_call_and_result_verified",stages={k:{"status":"passed"} for k in ("connection","tool_calling","tool_result","response_validation")});result={"passed":True}
 elif path.startswith("/api/auto-repair/providers/"):
    name=path.rsplit("/",1)[-1]
    if r.request.method=="DELETE":
        providers[:]=[p for p in providers if p["name"]!=name];agents[:]=[a for a in agents if a["id"]!="external:"+name]
    else:
        body=r.request.post_data_json;assert body["url"].startswith("https://")
        item={"name":name,"url":body["url"],"model":body["model"],"context_chars":body["context_chars"],"has_token":True}
        providers[:]=[p for p in providers if p["name"]!=name]+[item]
        if not any(a["id"]=="external:"+name for a in agents):agents.append({"id":"external:"+name,"label":name,"kind":"external","available":True,"ready":False,"reason":"not_tested","next_test":0})
    result=snapshot()
 elif path=="/api/auto-repair/diagnose":
    assert r.request.post_data_json["model"]=="fixture/default";rows[0]["status"]="Queued";result=snapshot()
 elif path.endswith("/control"):
    action=r.request.post_data_json["action"];rows[0]["status"]={"pause":"Paused","retry":"Queued","rollback":"Rolled Back"}[action];result=snapshot()
 elif path=="/api/auto-repair":
    if r.request.method=="PUT":
        incoming=r.request.post_data_json
        assert incoming["revision"]==config["revision"]
        if incoming["enabled"]:assert any(a["id"]==incoming["primary"] and a["ready"] for a in agents)
        config.update(incoming);config["revision"]+=1
    result=snapshot()
 else:result=[]
 r.fulfill(status=200,content_type="application/json",body=json.dumps(result))
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 errors=[]
 def page_for(lang,width,height):
    p=b.new_page(viewport={"width":width,"height":height});p.set_default_timeout(12000)
    p.on("pageerror",lambda e:errors.append(str(e)))
    p.add_init_script(f"localStorage.setItem('wb_page','autorepair');localStorage.setItem('wb_language','{lang}')")
    p.route("http://localhost/**",handler);p.goto("http://localhost/")
    p.locator(".wb-autorepair").wait_for()
    return p
 p=page_for("en",1440,1000)
 assert not p.get_by_role("button",name="Enable Auto Repair",exact=True).is_enabled()
 p.get_by_text("Test details",exact=True).click()
 assert p.get_by_text("The agent did not return the required valid tool call").is_visible()
 p.get_by_label("1. Primary repair agent").select_option(agents[0]["id"])
 p.get_by_role("button",name="Test capabilities").first.click()
 p.wait_for_function("()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Enable Auto Repair'&&!b.disabled)")
 p.get_by_role("switch").check()
 p.get_by_role("button",name="Enable Auto Repair",exact=True).click()
 p.get_by_role("button",name="Disable Auto Repair",exact=True).wait_for()
 assert config["optimization"]
 p.get_by_role("button",name="Add provider").click()
 p.get_by_label("Provider name",exact=True).fill("independent")
 p.get_by_label("Chat completions endpoint").fill("https://provider.example/v1/chat/completions")
 p.get_by_label("Model ID",exact=True).fill("model-a")
 p.get_by_label("API key (optional)").fill("fixture-secret")
 p.get_by_role("button",name="Save provider").click()
 p.locator(".wb-provider-row").wait_for()
 assert "fixture-secret" not in p.locator("body").inner_text()
 p.get_by_role("button",name="Edit",exact=True).click()
 assert p.get_by_label("API key (optional)").input_value()==""
 p.get_by_label("Model ID",exact=True).fill("model-b")
 p.get_by_role("button",name="Save provider").click()
 p.locator(".wb-provider-row").get_by_text("model-b",exact=False).wait_for()
 p.get_by_label("Destination",exact=True).select_option("fixture/default")
 p.get_by_role("button",name="Diagnose & repair").click()
 p.get_by_role("button",name="Inspect",exact=True).click()
 p.get_by_role("heading",name="Timeline",exact=True).wait_for()
 p.screenshot(path=str(screens/"repair-en-desktop.jpg"),type="jpeg",quality=75,full_page=True)
 for label,status in (("Pause","Paused"),("Retry diagnosis","Queued"),("Rollback","Rolled Back")):
    p.once("dialog",lambda dialog:dialog.accept()) if label=="Rollback" else None
    p.get_by_role("button",name=label,exact=True).click()
    p.wait_for_function(f"()=>document.querySelector('.wb-autorepair').innerText.includes('{status}')")
 p.once("dialog",lambda dialog:dialog.accept())
 p.get_by_role("button",name="Remove",exact=True).click()
 p.wait_for_function("()=>document.querySelectorAll('.wb-provider-row').length===0")
 for lang,width,height in (("en",1440,960),("fa",1440,960),("en",768,1024),("fa",390,844)):
    q=page_for(lang,width,height)
    q.get_by_role("button",name="Add provider" if lang=="en" else "افزودن Provider").click()
    # Full-page body overflow is a bug; horizontal table scrolling is OK.
    metrics=q.evaluate("""()=>({page:document.documentElement.scrollWidth,viewport:innerWidth,table:[...document.querySelectorAll('.wb-repair-table')].map(e=>({w:e.clientWidth,scroll:e.scrollWidth,parent:e.parentElement.clientWidth})),card:document.querySelector('.wb-autorepair').clientWidth})""")
    print(lang,width,metrics)
    assert metrics["page"]<=width+2,metrics
    assert all(t["w"]<=t["parent"]+1 for t in metrics["table"]),metrics
    q.screenshot(path=str(screens/f"repair-{lang}-{width}.jpg"),type="jpeg",quality=75,full_page=True)
    q.close()
 assert not errors,errors
 print("PASS browser: readiness stages, toggle, activation, provider create/edit/remove, manual diagnosis, pause/retry/rollback, EN/FA widths 1440/768/390, screenshots")
 b.close()
