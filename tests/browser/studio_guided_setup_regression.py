"""Actual Studio UI and i18n in Chromium, isolated server/extension transport."""
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src")
stub=r"""(lang)=>{
 window.calls=[];window.saved=[];window.failVariant=false;window.errors=[];
 window.addEventListener('error',e=>errors.push(e.message));
 window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
 window.confirm=()=>true;
 const clone=x=>JSON.parse(JSON.stringify(x));
 window.chrome={storage:{local:{get:async()=>({wb_language:lang}),set:async()=>{}},onChanged:{addListener:()=>{}}},runtime:{sendMessage:async msg=>{
 const {operation:op,data:d={}}=msg;calls.push({op,d:clone(d)});
 let m=saved.find(m=>m.name===d.name);
 const result=value=>({result:clone(value)});
 if(op==='list')return result(saved);
 if(op==='current_page')return result({url:'https://fixture.test/',busy:false});
 if(op==='local_phase')return result('home');
 if(['resize','frame_ready','move','close'].includes(op))return result({});
 if(op==='create'){
   if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(d.name))return {error:'invalid ID'};
   if(saved.length)return {error:'profile already exists'};
   m={name:d.name,url:'https://fixture.test/',profile:'fixture',attached:true,version:1,status:'draft',elements:{},workflows:{},variants:{}};saved.push(m);return result(m);
 }
 if(op==='bind'){m.attached=true;return result(m)}
 if(op==='variant_save'){
   if(failVariant){failVariant=false;return {error:'temporary variant creation failure'}}
   m.variants[d.variant]={elements:{},workflows:{},steps:d.steps,activation_mode:d.activation_mode,status:'draft',revision:1};return result(m);
 }
 if(op==='local_capture')return result({role:d.role,tag:'div',selectors:['#'+d.role],phase:'any',...(d.role==='response'&&!d.manual?{response_pattern:{kind:'heading',scope:'#conversation',anchor:'h4',label:'Fixture response'}}:{})});
 if(op==='variant_element'){const v=m.variants[d.variant];if(d.locator)v.elements[d.role]=d.locator;else delete v.elements[d.role];v.revision++;v.status='draft';return result(m)}
 if(op==='variant_validate'){const v=m.variants[d.variant];if(!['input','send','response'].every(r=>v.elements[r]||m.elements[r]))return {error:'Missing required element'};v.status='ready';v.validated_version=m.version;v.validated_revision=v.revision;v.validation=[{passed:true,expected:'MODEL-fixture',actual:'MODEL-fixture'}];return result(m)}
 if(op==='local_test')return result({ok:true,count:1,preview:'Sample'});
 if(op==='accounts')return result({accounts:[],active:null,defaultId:null});
 if(op==='variant_session'){const v=m.variants[d.variant];v.session=d.session;v.revision++;v.status='draft';return result(m)}
 return {error:'Unexpected '+op};
 }}};
}"""
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 def boot(lang='en',seed=None):
  p=b.new_page(viewport={"width":410,"height":710});p.set_default_timeout(6000)
  p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body="<html><body></body></html>"))
  p.goto("http://localhost/?site=https%3A%2F%2Ffixture.test%2F")
  p.evaluate(stub,lang)
  if seed:p.evaluate("s=>window.saved=s",seed)
  p.add_script_tag(content=(src/"i18n.js").read_text())
  p.add_script_tag(content=(src/"studio-ui.js").read_text())
  return p
 p=boot()
 p.get_by_role('button',name='Connect website & continue').wait_for()
 assert p.get_by_role('textbox',name='Website profile ID').input_value()=='fixture.test'
 p.get_by_role('textbox',name='Website profile ID').fill('FlashChat')
 p.get_by_role('button',name='Connect website & continue').click()
 p.get_by_role('heading',name='Capture message controls').wait_for()
 assert p.get_by_role('combobox',name='API model').input_value()=='default'
 assert p.locator('#setupAction button').inner_text()=='Capture next: Message input'
 for role in ['input','send','response']:
  p.locator('#setupAction button').click()
  p.wait_for_function("role=>saved[0].variants.default.elements[role]!=null",arg=role)
  p.wait_for_function("()=>!document.querySelector('#setupAction button').disabled")
 assert p.locator('#setupAction button.success').inner_text()=='Run validation'
 assert p.evaluate("calls.filter(c=>c.op==='local_capture').at(-1).d.manual") is False
 assert p.get_by_text('Learned author boundary').is_visible()
 assert not p.get_by_role('button',name='Thinking',exact=True).is_visible()
 p.locator('#setupAction button').click()
 p.get_by_text('✓ Ready for API requests').wait_for()
 assert p.get_by_text('Validation passed',exact=True).is_visible()
 assert p.locator('#setupAction button').inner_text()=='Run validation again'
 assert p.evaluate("calls.filter(c=>c.op==='variant_validate').length")==1
 assert p.evaluate("calls.filter(c=>c.op==='create'||c.op==='variant_save').map(c=>c.op)")==['create','variant_save']
 assert p.evaluate("calls.filter(c=>c.op==='variant_element').length")==3
 p.get_by_text('Profile & accounts',exact=True).click()
 p.get_by_role('button',name='Profile defaults (shared)').click()
 p.get_by_role('heading',name='Profile defaults (advanced)').wait_for()
 assert p.locator('#setupAction').is_hidden()
 assert p.get_by_text('Changes here can invalidate existing model validations.',exact=False).is_visible()
 p.get_by_role('button',name='Back to model setup',exact=True).click()
 p.get_by_role('heading',name='Model setup').wait_for()
 p.get_by_text('Optional model settings',exact=True).click()
 p.get_by_role('button',name='Conversation',exact=True).click()
 p.get_by_role('heading',name='Conversation settings').wait_for()
 assert p.locator('#setupAction button.success').is_visible()
 p.get_by_role('button',name='+ Model',exact=True).click()
 p.get_by_role('heading',name='Add an API model').wait_for()
 p.locator('#view input').first.fill('SecondModel')
 p.get_by_role('button',name='Use current website model').click()
 p.get_by_role('heading',name='Capture message controls').wait_for()
 assert p.get_by_role('combobox',name='API model').input_value()=='SecondModel'
 assert p.evaluate("saved[0].variants.default.status")=='ready'
 assert p.evaluate("errors")==[],p.evaluate("errors")
 seed=p.evaluate("saved");p.close()
 # Existing single model opens automatically. No mutations to its mapping.
 single=[{**seed[0],"variants":{"default":seed[0]["variants"]["default"]}}]
 p=boot(seed=single)
 p.get_by_role('heading',name='Model setup').wait_for()
 assert p.get_by_role('combobox',name='API model').input_value()=='default'
 assert p.evaluate("calls.filter(c=>c.op==='variant_save'||c.op==='variant_element'||c.op==='create')")==[]
 assert p.evaluate("errors")==[]
 p.close()
 # Failed second step leaves a usable saved profile; retry does not duplicate it.
 p=boot()
 p.get_by_role('button',name='Connect website & continue').wait_for()
 p.evaluate("failVariant=true")
 p.get_by_role('button',name='Connect website & continue').click()
 p.get_by_text('temporary variant creation failure').wait_for()
 p.get_by_role('heading',name='Add an API model').wait_for()
 p.get_by_role('button',name='Use current website model').click()
 p.get_by_role('heading',name='Capture message controls').wait_for()
 assert p.evaluate("calls.filter(c=>c.op==='create').length")==1
 assert p.evaluate("errors")==[]
 p.close()
 p=boot('fa')
 p.get_by_role('button',name='اتصال سایت و ادامه').wait_for()
 assert p.locator('html').get_attribute('dir')=='rtl'
 p.get_by_text('تنظیم شناسه مدل',exact=True).click()
 p.get_by_role('textbox',name='شناسه اولین مدل (اختیاری)').fill('Custom')
 p.get_by_role('button',name='اتصال سایت و ادامه').click()
 p.get_by_role('heading',name='انتخاب المان‌های پیام').wait_for()
 assert p.get_by_role('combobox',name='مدل API').input_value()=='Custom'
 assert p.locator('#setupAction').is_visible()
 assert p.evaluate("errors")==[]
 print("PASS Studio: one-step first profile + default model, uppercase ID, guided capture, smart response, green validation, shared scope, optional settings, second model, existing profile, recoverable setup, Persian custom ID")
 b.close()
