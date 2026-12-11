"""Recorded recovery workflow through the actual worker and DOM agent."""
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src");agent=(src/"agent.js").read_text();worker=(src/"worker.js").read_text()
helpers=worker[worker.index("const responseJournal=new Map();"):worker.index("async function rpc(ws,m){")]
chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
probe=worker[worker.index("async function ruleHealthProbe("):worker.index("\n// A short-lived, per-tab journal")]
a=worker.index("async function runWorkflow(")
# The function is followed by another top-level declaration.
import re
z=re.search(r"\n(?:async function|function|const|let) ",worker[a+1:]);flow=worker[a:a+1+z.start()]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);p=b.new_page(viewport={"width":1000,"height":800});p.set_default_timeout(12000)
 p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><main><input id="guest" type="text" aria-label="Guest name"><button id="login">Continue</button><div id="chat" hidden><div id="messages" role="log"></div><textarea id="composer" aria-label="Message"></textarea><button id="send" aria-label="Send message">Send</button></div></main></body></html>'))
 p.goto("http://localhost/")
 p.evaluate("""()=>{window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}},permissions:{contains:async()=>true},tabs:{sendMessage:async()=>{},get:async()=>({id:1,url:location.href,pinned:false,audible:false,status:'complete'})}};window.logins=0;window.sends=0;document.querySelector('#login').onclick=()=>{logins++;if(document.querySelector('#guest').value==='fixture-guest'){document.querySelector('#chat').hidden=false;document.querySelector('#login').hidden=true;document.querySelector('#guest').hidden=true}};document.querySelector('#send').onclick=()=>{sends++;let t=document.querySelector('#composer'),v=t.value;t.value='';for(const [role,value] of [['user',v],['assistant',v.split(' ').at(-1)]]){let n=document.createElement('article');n.dataset.messageAuthorRole=role;n.innerText=value;document.querySelector('#messages').append(n)}}}""")
 p.add_script_tag(content=agent)
 p.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 const ws={},socket=ws,manualTabs=new Set(),ownedTabs=new Map(),accountLocks=new Map(),openingOrigins=new Map(),siteHealthJobs=new Map(),jobs=new Map(),studioTabs=new Set();
 const smartTabLimit=0,manualHeld=()=>false,idleOrigin=u=>new URL(u).origin,waitForTab=async()=>{},managedActivity=async()=>{},saveOwned=async()=>{},disposeOwned=async()=>{},createManagedTab=async()=>({id:1});
 """+helpers+chat+flow+probe+"""
 window.testProbe=args=>ruleHealthProbe(ws,{id:'fixture',url:location.origin+'/',profile:'fixture',args},location.origin);
 """)
 def loc(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc('[data-message-author-role="assistant"]',"article","response"),"input":loc("#composer","textarea","input"),"send":loc("#send","button","send")},"session":{"home_url":"http://localhost/","quiet_seconds":3},"repair_actions":["run_workflow:login"],"repair_expected":"MODEL-1234ABCD","recovery_workflows":{"run_workflow:login":{"steps":[{"operation":"fill","target":loc("#guest","input","action")},{"operation":"click","target":loc("#login","button","action")}],"value":"fixture-guest"}}}
 result=p.evaluate("args=>testProbe(args)",args)
 assert result["status"]=="ready" and result["answer"]=="MODEL-1234ABCD" and result["completed_actions"]==args["repair_actions"],result
 assert p.evaluate("[logins,sends]")==[1,1]
 # Deliberately recorded Send control must not produce an extra message.
 args["recovery_workflows"]["run_workflow:login"]["steps"]=[{"operation":"click","target":loc("#send","button","action")}]
 result=p.evaluate("args=>testProbe(args)",args)
 assert result["status"]=="workflow_uncertain" and p.evaluate("[logins,sends]")==[1,1],result
 print("PASS Chromium: recorded Fill/Click recovery, same-tab exact response verification, mapped Send protected")
 # A previously unknown page state: semantic popup plus unique observed button.
 p.evaluate("""()=>{document.querySelector('#messages').replaceChildren();document.querySelector('#chat').hidden=true;const dialog=document.createElement('div');dialog.id='repair-popup';dialog.setAttribute('role','dialog');const btn=document.createElement('button');btn.id='repair-dismiss';btn.textContent='Dismiss';dialog.append(btn);document.querySelector('main').append(dialog);btn.onclick=()=>{logins++;dialog.remove();document.querySelector('#chat').hidden=false}}""")
 observed=p.evaluate("args=>rpc('repair_structure',args)",args)
 candidates=observed["dom_candidates"]
 dialog=next(x for x in candidates if x["kind"]=="dialog")
 control=next(x for x in candidates if x["action"]=="dismiss")
 assert control["label"]=="dismiss" and dialog["selector"]=='div[id="repair-popup"]',candidates
 a="run_workflow:ai-dom-0123456789abcdef"
 args.update(repair_actions=[a],repair_expected="MODEL-5678ABCD",recovery_workflows={a:{"steps":[{"operation":"click","target":{**loc(control["selector"],"button","action"),"expected_text":"dismiss"}}],"value":"","dom_generated":True,"detector":[dialog["selector"],control["selector"]]}},observation_selectors=[dialog["selector"],control["selector"]])
 result=p.evaluate("args=>testProbe(args)",args)
 assert result["status"]=="ready" and result["answer"]=="MODEL-5678ABCD" and result["completed_actions"]==[a],result
 assert p.evaluate("[logins,sends]")==[2,2]
 assert all(result["states"][x] is False for x in args["observation_selectors"])
 # No matching detector => no clicks, no test message.
 result=p.evaluate("args=>testProbe(args)",args)
 assert result["reason"]=="generated_detector_not_present" and p.evaluate("[logins,sends]")==[2,2],result
 # A malicious or changed label with identical ID is not a valid target.
 p.evaluate("""()=>{const dialog=document.createElement('div');dialog.id='repair-popup';dialog.setAttribute('role','dialog');const btn=document.createElement('button');btn.id='repair-dismiss';btn.textContent='Delete account';btn.onclick=()=>logins++;dialog.append(btn);document.querySelector('main').append(dialog)}""")
 result=p.evaluate("args=>testProbe(args)",args)
 assert result["status"]=="workflow_uncertain" and p.evaluate("[logins,sends]")==[2,2],result
 print("PASS DOM-generated detector and safe click, exact response in same tab, missing detector and changed label block action")

 b.close()
