from pathlib import Path
from playwright.sync_api import sync_playwright
import json,mimetypes,time
root=Path("/dist");now=time.time()
rows=[{"id":"chatcmpl-fixture-1","state":"OFFERED","created":now-15,"updated":now,"destination":"fixture/strong","public_model":"medium","conversation":"fixture-conversation","timeline":[{"state":"PREPARING","at":now-15},{"state":"SUBMITTED","at":now-12},{"state":"VALIDATED","at":now-1},{"state":"OFFERED","at":now}],"possibly_sent":True,"context_chars":4552,"policy_revision":7,"context_reuse":True,"recovery_count":1,"has_result":True,"has_raw":False,"active":False,"explicit_idempotency":True,"archive_count":3,"archive_chars":81350,"mission_id":"demo-mission","agent_id":"parent","mission_group":"group-a"},{"id":"chatcmpl-fixture-2","state":"UNCERTAIN","created":now-25,"updated":now-1,"destination":"fixture/light","public_model":"fast","conversation":"other-conversation","timeline":[{"state":"SUBMITTING","at":now-25},{"state":"UNCERTAIN","at":now-1}],"possibly_sent":True,"reason":"Original response evidence unavailable","has_result":False,"has_raw":False,"active":False,"explicit_idempotency":False}]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);page=b.new_page(viewport={"width":1440,"height":920});page.set_default_timeout(10000)
 errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
 page.add_init_script("localStorage.setItem('wb_page','executions');localStorage.setItem('wb_language','en')")
 def handler(r):
    path=r.request.url.split("localhost",1)[1].split("?")[0]
    if not path.startswith("/api/"):
        file=root/(path.lstrip("/") or "index.html")
        if not file.exists():r.fulfill(status=404,body="missing");return
        r.fulfill(status=200,content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",body=file.read_bytes());return
    if path=="/api/auth/session":result={"authenticated":True}
    elif path=="/api/executions":result={"runs":rows,"model_quality":[{"model":"fixture/strong","samples":21,"accepted_rate":1,"first_pass_rate":.95}]}
    else:result=[]
    r.fulfill(status=200,content_type="application/json",body=json.dumps(result))
 page.route("http://localhost/**",handler);page.goto("http://localhost/")
 page.get_by_role("heading",name="Execution journal").wait_for()
 page.get_by_text("fixture/strong",exact=True).first.wait_for()
 page.get_by_role("button",name="Inspect",exact=True).first.click()
 page.get_by_role("heading",name="Execution details").wait_for()
 assert page.get_by_text("Validated result stored",exact=False).is_visible()
 assert page.get_by_text("81,350",exact=True).is_visible()
 page.get_by_role("combobox",name="Execution status").select_option("issues")
 page.locator(".wb-execution-center table").first.get_by_role("row").filter(has_text="fixture/light").wait_for()
 assert page.locator(".wb-execution-center table").first.get_by_role("row").filter(has_text="fixture/strong").count()==0
 page.get_by_role("combobox",name="Execution status").select_option("all")
 page.get_by_role("combobox",name="Mission").select_option("group-a")
 page.locator(".wb-execution-center table").first.get_by_role("row").filter(has_text="fixture/strong").wait_for()
 assert page.get_by_text("95.0%",exact=True).is_visible()
 assert errors==[],errors
 print("PASS built Execution Center: durable states, details, timeline, mission filter, quality, no browser errors")
 b.close()
