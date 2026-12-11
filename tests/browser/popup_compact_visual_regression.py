import os,json,mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path('/src')
baseline=os.getenv('BASELINE')=='1'
def overlap(a,b):
 return min(a['right'],b['right'])-max(a['left'],b['left'])>.5 and min(a['bottom'],b['bottom'])-max(a['top'],b['top'])>.5
with sync_playwright() as p:
 b=p.chromium.launch(headless=True)
 cases=[('en',145,False)] if baseline else [('en',145,False),('fa',145,False),('en',151,False),('en',191,False),('fa',320,False),('en',320,True)]
 for lang,width,empty in cases:
  page=b.new_page(viewport={'width':width,'height':480},device_scale_factor=2 if width<=151 else 1,reduced_motion='reduce')
  errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.add_init_script('''(opt=>{Object.defineProperty(window,'chrome',{configurable:true,value:{runtime:{getManifest:()=>({version:'0.7.76'}),onMessage:{addListener:()=>{}},
   sendMessage:async m=>m.type==='popup_managed_tabs'?{ok:true,tabs:opt.empty?[]:[{id:1,site:'one.invalid',status:'temporary',expiresInSeconds:120},{id:2,site:'two.invalid',status:'warm'},{id:3,site:'three.invalid',status:'protected'},{id:4,site:'four.invalid',status:'active'},{id:5,site:'four.invalid',status:'warm'}]}:{state:{status:'connected',clientName:'Laptop · Browser with long display name',pingMs:21,latestVersion:'0.7.76'}}},
   storage:{local:{get:async()=>({wb_language:opt.lang}),set:async()=>{}}},tabs:{query:async()=>[{id:20,url:'https://fixture-site.invalid/'}]},permissions:{contains:async()=>false}}})})('''+json.dumps({'lang':lang,'empty':empty})+''')''')
  def route(req):
   f=ROOT/req.request.url.split('localhost/',1)[1].split('?',1)[0]
   if not f.is_file():req.fulfill(status=404,body='not found');return
   req.fulfill(status=200,content_type=mimetypes.guess_type(f.name)[0] or 'application/octet-stream',body=f.read_bytes())
  page.route('http://localhost/**',route);page.goto('http://localhost/popup.html')
  page.locator('#status.connected').wait_for()
  page.locator('#managedSites').wait_for()
  page.evaluate('document.fonts.ready')
  box=page.evaluate("""()=>{const out={};for(const id of ['.brand h1','#status','#language','#settings','#panel','#managedTitle']){
    const e=document.querySelector(id), r=document.createRange();r.selectNodeContents(e);
    out[id]=(id==='.brand h1'?r.getBoundingClientRect():e.getBoundingClientRect()).toJSON();
   }return {boxes:out,scroll:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,content:document.body.getBoundingClientRect().height,dir:document.documentElement.dir}}""")
  if not baseline:
   assert box['scroll']<=width and box['height']<=480 and box['content']<350,box
   assert not any(overlap(box['boxes']['.brand h1'],box['boxes'][s]) for s in ('#status','#language','#settings')),box
   assert not any(overlap(box['boxes']['#status'],box['boxes'][s]) for s in ('#language','#settings')),box
   assert page.locator('#status').evaluate("e=>getComputedStyle(e).whiteSpace")== 'nowrap'
   assert page.locator('#allow').is_enabled() and page.locator('#panel').is_visible()
   assert not page.locator('#nextStep').is_visible() and not page.locator('#refreshManaged').is_visible()
  page.screenshot(path=f"/shots/{'before' if baseline else 'after'}-{lang}-{width}{'-empty' if empty else ''}.jpg",type='jpeg',quality=52,scale='css',clip={'x':0,'y':0,'width':width,'height':min(480,max(1,int(box['content']+1)))})
  if not baseline:
   summary=page.locator('#managedSites > summary');summary.focus();page.keyboard.press('Enter')
   assert page.locator('#refreshManaged').is_visible()
   if not empty:assert page.locator('#managedList > li').count()==4
   else:assert page.locator('#managedMessage').inner_text()
   page.keyboard.press('Enter');assert not page.locator('#refreshManaged').is_visible()
   maint=page.locator('.maintenance > summary');maint.focus();page.keyboard.press('Enter')
   assert page.locator('#checkUpdate').is_visible() and page.locator('#version').is_visible()
   page.keyboard.press('Enter')
   page.locator('#settings').focus();page.keyboard.press('Enter');assert page.locator('#connection').is_visible()
  assert not errors,errors
  print(lang,width,empty,'content height',round(box['content']),'scroll',box['scroll'],box['height'],flush=True)
  page.close()
 b.close()
