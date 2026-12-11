import os,json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path('/src')
baseline=os.getenv('BASELINE')=='1'
def overlap(a,b):
 return min(a['right'],b['right'])-max(a['left'],b['left'])>.5 and min(a['bottom'],b['bottom'])-max(a['top'],b['top'])>.5
with sync_playwright() as p:
 b=p.chromium.launch(headless=True)
 for lang,width,scale in ([('en',191,2)] if baseline else [('en',191,2),('fa',191,2),('en',250,1),('fa',320,1),('en',360,1)]):
  page=b.new_page(viewport={'width':width,'height':660},device_scale_factor=scale,reduced_motion='reduce')
  errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.add_init_script('''(lang=>{Object.defineProperty(window,'chrome',{configurable:true,value:{runtime:{getManifest:()=>({version:'0.7.75'}),onMessage:{addListener:()=>{}},
   sendMessage:async m=>m.type==='popup_managed_tabs'?{ok:true,tabs:[{id:1,site:'one.invalid',status:'temporary',expiresInSeconds:120},{id:2,site:'two.invalid',status:'warm'},{id:3,site:'three.invalid',status:'protected'},{id:4,site:'four.invalid',status:'active'},{id:5,site:'four.invalid',status:'warm'}]}:{state:{status:'connected',clientName:'Laptop · Browser with long display name',pingMs:21,latestVersion:'0.7.75'}}},
   storage:{local:{get:async()=>({wb_language:lang}),set:async()=>{}}},tabs:{query:async()=>[{id:20,url:'https://fixture-site.invalid/'}]},permissions:{contains:async()=>false}}})})('''+json.dumps(lang)+''')''')
  def route(req):
   f=ROOT/req.request.url.split('localhost/',1)[1].split('?',1)[0]
   if not f.is_file():req.fulfill(status=404,body='not found');return
   req.fulfill(status=200,content_type=mimetypes.guess_type(f.name)[0] or 'application/octet-stream',body=f.read_bytes())
  page.route('http://localhost/**',route)
  page.goto('http://localhost/popup.html')
  page.locator('#status.connected').wait_for()
  page.locator('#managedSites').wait_for()
  page.evaluate('document.fonts.ready')
  boxes=page.evaluate("""()=>{const out={};for(const id of ['.brand h1','#status','#language','#settings','#managedTitle','#refreshManaged']){
   const e=document.querySelector(id),r=document.createRange();r.selectNodeContents(e);
   out[id]=(id==='.brand h1'?r.getBoundingClientRect():e.getBoundingClientRect()).toJSON();
  }return {boxes:out,scroll:document.documentElement.scrollWidth,dir:document.documentElement.dir}}""")
  collision=any(overlap(boxes['boxes']['.brand h1'],boxes['boxes'][s]) for s in ('#status','#language','#settings'))
  if baseline: assert collision,boxes
  else:
   assert not collision and boxes['scroll']<=width,boxes
   assert not overlap(boxes['boxes']['#status'],boxes['boxes']['#language']),boxes
   assert not overlap(boxes['boxes']['#managedTitle'],boxes['boxes']['#refreshManaged']),boxes
   assert boxes['dir']==('rtl' if lang=='fa' else 'ltr'),boxes
   page.locator('#settings').focus();assert page.locator('#settings').evaluate("e=>e.matches(':focus-visible')")
   page.keyboard.press('Enter');assert page.locator('#connection').is_visible();page.keyboard.press('Enter');assert not page.locator('#connection').is_visible()
  assert not errors,errors
  page.screenshot(path=f"/shots/{'before' if baseline else 'after'}-{lang}-{width}.jpg",type='jpeg',quality=52,clip={'x':0,'y':0,'width':width,'height':min(500,660)})
  print(lang,width,scale,'collision',collision,'page',boxes['scroll'],flush=True)
  page.close()
 b.close()
