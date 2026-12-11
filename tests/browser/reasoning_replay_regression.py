"""Isolated real Chromium DOM regression: no network or production account."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root=Path(os.environ.get("WEBBRIDGE_TEST_SOURCE","/src"))
agent=(root/"agent.js").read_text()
worker=(root/"worker.js").read_text()
run_workflow=worker[worker.index("async function runWorkflow("):worker.index("\nasync function recoverSite(",worker.index("async function runWorkflow("))]
HTML="""<!doctype html><html><body>
<button id="mode" aria-label="Select model" aria-haspopup="menu" aria-controls="menu" aria-expanded="false">Instant</button>
<div id="menu" role="menu" hidden><div id="power" role="menuitem" aria-label="Power" style="display:flex;width:300px;height:48px;cursor:pointer;background:#ddd"><span style="flex:1">Instant</span><span style="flex:1">Medium</span><span style="flex:1">High</span></div></div>
<script>
let effort='Instant';window.clicks=[];
const mode=document.querySelector('#mode'),menu=document.querySelector('#menu'),power=document.querySelector('#power');
mode.onclick=()=>{menu.hidden=!menu.hidden;mode.setAttribute('aria-expanded',String(!menu.hidden));mode.textContent=menu.hidden?effort:'Thinking effort';window.clicks.push(menu.hidden?'close':'open')};
power.onclick=e=>{const r=power.getBoundingClientRect();const i=Math.min(2,Math.max(0,Math.floor((e.clientX-r.left)/r.width*3)));effort=['Instant','Medium','High'][i];window.clicks.push('select:'+effort)};
</script></body></html>"""
def locator(css,tag,role="action",**extra):
    return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict",**extra}
def steps(level):
    x={"Instant":.16,"Medium":.5,"High":.84}[level]
    mode=locator('button[aria-label="Select model"]',"button")
    return [{"operation":"click","target":mode},
            {"operation":"click","target":locator('div[aria-label="Power"]',"div","action_option"),"click_x":x,"click_y":.5},
            {"operation":"click","target":{**mode,"role":"action_option","expected_text":"Thinking effort"}},
            {"operation":"verify","target":locator('button[aria-label="Select model"]',"button","condition"),"check":"text","fixed_value":level}]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    page=browser.new_page(viewport={"width":1000,"height":700})
    page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body=HTML))
    page.goto("http://localhost/")
    page.evaluate("""() => {window.chrome={runtime:{id:'fixture',onMessage:{addListener:fn=>window.agentListener=fn}},tabs:{get:async()=>({status:'complete'})}}}""")
    page.add_script_tag(content=agent)
    page.add_script_tag(content="""
        const pause=ms=>new Promise(r=>setTimeout(r,Math.min(ms,20)));
        function checkJob(){}
        async function waitForTab(){}
        async function agentCall(job,command,args){return new Promise((resolve,reject)=>{
          window.agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result))
        })}
        """+run_workflow+"""
        window.replay=async steps=>{const progress=[];const args={reasoning_preset:true,action:'reasoning_fixture',elements:{},steps};const result=await runWorkflow({tab:1},args,(type,data)=>progress.push(data));return {result,progress,clicks:window.clicks.slice(),label:document.querySelector('#mode').textContent}}
        """)
    for level in ("Medium","High","Instant"):
        page.evaluate("window.clicks=[]")
        outcome=page.evaluate("steps=>window.replay(steps)",steps(level))
        assert outcome["label"]==level,outcome
        assert outcome["clicks"]==["open","select:"+level,"close"],outcome
        assert any(p["step"]==2 and p["status"]=="done" for p in outcome["progress"]),outcome
    # A genuinely open popup is safe to keep open; the selection still executes.
    page.click("#mode")
    page.evaluate("window.clicks=[]")
    outcome=page.evaluate("steps=>window.replay(steps)",steps("High"))
    assert outcome["clicks"]==["select:High","close"],outcome
    assert any(p["step"]==1 and p["status"]=="skipped" for p in outcome["progress"]),outcome
    assert outcome["label"]=="High"
    # Same parent has multiple click positions. A checked parent does not establish
    # the requested selection. A subsequent visible button cannot skip that click.
    page.click("#mode")
    page.evaluate("document.querySelector('#power').setAttribute('aria-selected','true');window.clicks=[]")
    outcome=page.evaluate("steps=>window.replay(steps)",steps("Medium"))
    assert outcome["clicks"]==["select:Medium","close"],outcome
    print("PASS: real Chromium DOM, three reasoning levels, nested coordinate click, open-menu idempotence, final verification")
    browser.close()
