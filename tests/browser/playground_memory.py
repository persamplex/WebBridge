"""Network-disabled Chromium against the built dashboard and synthetic API."""
import json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path("/dist")
requests=[]
models=[dict(name=n,status="ready",client_id="fixture",url=f"https://{n.lower()}.invalid/") for n in ("siteA","siteB","siteC")]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);page=b.new_page(viewport={"width":1440,"height":920});page.set_default_timeout(12000)
 errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
 page.add_init_script("localStorage.setItem('wb_page','playground');localStorage.setItem('wb_language','en')")
 def handler(r):
    path=r.request.url.split("localhost",1)[1].split("?")[0]
    if not path.startswith("/api/"):
        file=root/(path.lstrip("/") or "index.html")
        if not file.exists():r.fulfill(status=404,body="missing");return
        r.fulfill(status=200,content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream",body=file.read_bytes());return
    if path=="/api/auth/session":result={"authenticated":True}
    elif path=="/api/models":result=models
    elif path=="/api/clients":result=[{"id":"fixture","status":"connected","name":"Fixture"}]
    elif path in ("/api/playground/chat","/api/playground/handoff"):
        req=r.request.post_data_json;requests.append((path,req))
        if req.get("prompt")=="SIMULATE UNCERTAIN":
            r.fulfill(status=503,content_type="application/json",body='{"detail":"Fixture failed"}');return
        text="Answer from "+req["model"]
        sse="data: "+json.dumps({"choices":[{"delta":{"content":text},"finish_reason":"stop"}]})+"\n\ndata: [DONE]\n\n"
        r.fulfill(status=200,content_type="text/event-stream",body=sse);return
    else:result=[]
    r.fulfill(status=200,content_type="application/json",body=json.dumps(result))
 page.route("http://localhost/**",handler);page.goto("http://localhost/")
 page.get_by_role("heading",name="Conversation memory").wait_for()
 mode=page.locator("#pg-mode");models_sel=page.locator("#pg-model");prompt=page.get_by_role("textbox",name="Test message")
 memory=page.get_by_role("checkbox",name="Enable for this conversation")
 send=page.get_by_role("button",name="Send message")
 draft=page.get_by_role("button",name="Draft from completed turns")
 note=page.locator("#pg-handoff-note");target=page.locator("#pg-handoff-model")
 def enter(message,site):
    previous_count=len(requests)
    prompt.fill(message);send.click()
    expect(page.get_by_text("Answer from "+site,exact=True).last).to_be_visible()
    assert len(requests)==previous_count+1
 mode.select_option("private");models_sel.select_option("siteA")
 expect(memory).to_be_disabled();enter("PRIVATE EXCLUDE","siteA")
 assert requests[-1][1]["webbridge"]["private_chat"]
 mode.select_option("new");expect(memory).not_to_be_checked()
 enter("A residue","siteA");original=requests[-1][1]["webbridge"]["conversation_id"]
 memory.check();draft.click()
 assert "A residue" in note.input_value() and "PRIVATE EXCLUDE" not in note.input_value()
 note.fill("Bearer synthetic-token-not-real")
 target.select_option("siteB")
 prompt.fill("Continue freshly on B")
 expect(page.get_by_role("button",name="Continue with note → siteB")).to_be_disabled()
 note.fill("Reviewed task facts")
 assert len(requests)==2
 page.get_by_role("button",name="Continue with note → siteB").click()
 expect(page.get_by_text("Answer from siteB",exact=True)).to_be_visible()
 expect(models_sel).to_have_value("siteB")
 path,v=requests[-1]
 assert path.endswith("/handoff") and v["conversation_id"]!=original and v["model"]=="siteB" and v["destination_origin"]=="https://siteb.invalid"
 assert v["source_model"]=="siteA" and v["note"]=="Reviewed task facts" and v["prompt"]=="Continue freshly on B"
 assert "messages" not in v and "PRIVATE EXCLUDE" not in json.dumps(v) and "A residue" not in json.dumps(v)
 prior=v["conversation_id"]
 draft.click()
 assert "Reviewed task facts" in note.input_value() and "Answer from siteB" in note.input_value()
 assert "A residue" not in note.input_value()
 target.select_option("siteC");prompt.fill("Continue freshly on C")
 page.get_by_role("button",name="Continue with note → siteC").click()
 expect(models_sel).to_have_value("siteC")
 path,v=requests[-1]
 assert path.endswith("/handoff") and v["conversation_id"] not in (original,prior) and v["source_model"]=="siteB"
 memory.uncheck()
 assert not note.is_visible()
 models_sel.select_option("siteA")
 assert not memory.is_checked()
 enter("No handoff now","siteA")
 assert requests[-1][0].endswith("/chat") and requests[-1][1]["messages"]==[{"role":"user","content":"No handoff now"}]
 memory.check();draft.click();target.select_option("siteB");prompt.fill("SIMULATE UNCERTAIN")
 before=len(requests)
 page.get_by_role("button",name="Continue with note → siteB").click()
 expect(page.get_by_text("Handoff not confirmed.",exact=False)).to_be_visible()
 expect(models_sel).to_have_value("siteA")
 expect(note).to_have_value("")
 expect(prompt).to_have_value("")
 assert len(requests)==before+1
 assert errors==[],errors
 print("PASS Chromium: private/off excluded, editable A→B→C note, explicit send and distinct conversation IDs; ordinary model switch remains fresh")
 b.close()
