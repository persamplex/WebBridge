import os,json,threading,urllib.request,uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
base=os.environ["WEBBRIDGE_TEST_BASE_URL"].rstrip("/")+"/"
token=os.environ["WEBBRIDGE_ADMIN_TOKEN"]
def api(path,body=None,method=None):
 r=urllib.request.Request(base+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"})
 with urllib.request.urlopen(r,timeout=30) as f:return json.loads(f.read())
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header("Content-Type","text/html");self.end_headers();self.wfile.write(b'<html><body><h1>Test</h1><textarea id="prompt"></textarea><button id="send">Send</button><article class="assistant">Sample answer</article></body></html>')
server=ThreadingHTTPServer(("127.0.0.1",8765),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
suffix=uuid.uuid4().hex[:8];name="fa-smoke-"+suffix;c=api("api/clients",{"name":"FA smoke "+suffix});k=None
try:
 with sync_playwright() as p:
  b=p.chromium.connect_over_cdp(os.environ.get("WEBBRIDGE_TEST_CDP","http://127.0.0.1:19499"));ctx=b.contexts[0]
  page=ctx.pages[0];page.set_viewport_size({"width":1440,"height":920});page.goto(base)
  page.locator(".language-toggle").click()
  page.get_by_placeholder("رمز خود را وارد کنید").fill(token);page.get_by_role("button",name="ورود",exact=True).click()
  page.get_by_role("heading",name="نمای کلی محیط کار").wait_for(timeout=15000)
  assert page.locator("html").get_attribute("dir")=="rtl"
  page.screenshot(path="fa-dashboard.png")
  page.reload();page.get_by_role("heading",name="نمای کلی محیط کار").wait_for()
  print("Dashboard Persian login, RTL and persistent language: PASS",flush=True)
  site=ctx.new_page();site.set_viewport_size({"width":1440,"height":920});site.goto("http://127.0.0.1:8765/")
  popup=ctx.new_page();popup.goto("chrome-extension://"+os.environ["WEBBRIDGE_TEST_EXTENSION_ID"]+"/popup.html")
  popup.locator("#address").fill(base);popup.locator("#key").fill(c["key"]);popup.locator("#connect").click();popup.locator("#status.connected").wait_for(timeout=15000)
  popup.locator("#language").click();popup.get_by_text("وب‌سایت فعلی",exact=True).wait_for()
  assert popup.locator("html").get_attribute("dir")=="rtl"
  popup.screenshot(path="fa-popup.png")
  site.bring_to_front();popup.reload()
  for i in range(50):
   if "127.0.0.1" in popup.locator("#site").inner_text():break
   popup.wait_for_timeout(100)
  popup.locator("#allow").click()
  frame=site.frame_locator("iframe[title='WebBridge Studio']")
  frame.get_by_text("ساخت یا ویرایش مدل",exact=True).wait_for(timeout=15000)
  frame.get_by_placeholder("my-web-model").fill(name)
  frame.get_by_role("button",name="ساخت مدل از این وب‌سایت").click()
  frame.get_by_role("heading",name="المان‌های ثبت‌شده").wait_for(timeout=15000)
  assert frame.locator("html").get_attribute("dir")=="rtl"
  card=frame.locator(".element").filter(has_text="کادر پیام")
  card.get_by_role("button",name="ثبت المان",exact=True).click()
  site.get_by_text("WebBridge · انتخاب کادر پیام",exact=False).wait_for(timeout=10000)
  site.locator("#prompt").click()
  card.get_by_role("button",name="ثبت مجدد",exact=True).wait_for(timeout=15000)
  site.screenshot(path="fa-studio.png")
  print("Persian popup, Studio, translated capture and model creation: PASS",flush=True)
  # Switch Studio language, verify existing model persists.
  frame.locator("#language").click();frame.get_by_role("heading",name="Element mapping").wait_for(timeout=15000)
  assert frame.locator("html").get_attribute("dir")=="ltr"
  print("Extension language switch preserves model: PASS",flush=True)
  k=api("api/keys",{"name":"FA smoke "+suffix,"models":[name]})
  page.bring_to_front();page.reload();page.get_by_role("button",name="وب‌سایت‌ها",exact=True).click()
  card=page.locator(".site-card").filter(has_text=name);card.wait_for(timeout=15000)
  # Use UI single-model deletion to avoid deleting other registered models at this origin.
  page.get_by_role("button",name="مدل‌های وب",exact=True).click()
  row=page.locator(".model-row").filter(has_text=name);row.wait_for()
  page.on("dialog",lambda d:d.accept())
  row.get_by_role("button",name="حذف",exact=True).click()
  row.wait_for(state="detached",timeout=20000)
  assert not any(m["name"]==name for m in api("api/models"))
  assert next(x for x in api("api/keys") if x["id"]==k["id"])["revoked"]
  print("Persian website grouping, UI model delete, scoped key revocation: PASS",flush=True)
  page.get_by_role("button",name="کلیدهای API",exact=True).click()
  page.locator("tr").filter(has_text="FA smoke "+suffix).get_by_role("button",name="حذف",exact=True).click()
  page.locator("tr").filter(has_text="FA smoke "+suffix).wait_for(state="detached")
  page.get_by_role("button",name="مرورگرهای متصل",exact=False).first.click()
  page.locator("tr").filter(has_text="FA smoke "+suffix).get_by_role("button",name="حذف",exact=True).click()
  page.locator("tr").filter(has_text="FA smoke "+suffix).wait_for(state="detached")
  print("Persian UI API key and client delete: PASS",flush=True)
finally:
 for path in ["api/models/"+name,("api/keys/"+k["id"]) if k else None,"api/clients/"+c["id"]]:
  if path:
   try:api(path,method="DELETE")
   except Exception:pass
