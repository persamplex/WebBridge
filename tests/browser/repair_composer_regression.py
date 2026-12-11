"""Actual agent and health worker, disposable fixture with changed Home/chat controls."""
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src");agent=(src/"agent.js").read_text();worker=(src/"worker.js").read_text()
helpers=worker[worker.index("const responseJournal=new Map();"):worker.index("async function rpc(ws,m){")]
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
probe=worker[worker.index("async function ruleHealthProbe("):worker.index("\n// A short-lived, per-tab journal")]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);p=b.new_page(viewport={"width":1000,"height":800});p.set_default_timeout(12000)
 p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><main><div role="log" id="messages"></div><div id="form"><textarea id="home-composer" aria-label="Message"></textarea><button id="home-send" aria-label="Send">Send</button></div></main></body></html>'))
 p.goto("http://localhost/")
 p.evaluate("""()=>{window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}},permissions:{contains:async()=>true},tabs:{get:async()=>({id:1,url:location.href,pinned:false,audible:false}),sendMessage:async()=>{}}};window.clicks=0;window.install=()=>{document.querySelector('#form button').onclick=()=>{const text=document.querySelector('#form textarea').value;clicks++;for(const [role,value] of [['user',text],['assistant',text.split(' ').at(-1)]]){const n=document.createElement('article');n.dataset.messageAuthorRole=role;n.innerText=value;document.querySelector('#messages').append(n)};document.querySelector('#form').innerHTML='<textarea id="chat-composer" aria-label="New message"></textarea><button id="chat-send" aria-label="Send message">Send message</button>';history.replaceState({},'','/conversation/test');install()}};install()}""")
 p.add_script_tag(content=agent)
 p.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 const ws={},socket=ws,manualTabs=new Set(),ownedTabs=new Map(),accountLocks=new Map(),openingOrigins=new Map(),siteHealthJobs=new Map(),jobs=new Map(),studioTabs=new Set();
 const smartTabLimit=0,manualHeld=()=>false,idleOrigin=u=>new URL(u).origin,waitForTab=async()=>{},managedActivity=async()=>{},saveOwned=async()=>{},disposeOwned=async()=>{},createManagedTab=async()=>({id:1});
 """+helpers+run_chat+probe+"""
 window.testProbe=args=>ruleHealthProbe(ws,{id:'fixture',url:location.origin+'/',profile:'fixture',args},location.origin);
 """)
 def loc(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc('[data-message-author-role="assistant"]',"article","response"),"input":loc("#missing","textarea","input"),"send":loc("#missing","button","send")},"session":{"home_url":"http://localhost/","quiet_seconds":3},"repair_actions":[],"repair_expected":"MODEL-1234ABCD","repair_second_expected":"MODEL-ABCDEF12","repair_discover_composer":True}
 out=p.evaluate("args=>testProbe(args)",args)
 assert out["status"]=="ready" and out["second_answer"]=="MODEL-ABCDEF12",out
 assert out["composer_candidate"]["input"]["phase"]=="home"
 assert out["composer_candidate"]["input"]["hints"][0]["phase"]=="chat"
 assert p.evaluate("clicks")==2
 p.evaluate("()=>{const x=document.createElement('textarea');x.id='other-message';document.querySelector('main').append(x)}")
 assert p.evaluate("args=>rpc('repair_composer_candidate',args)",args) is None
 assert p.evaluate("clicks")==2
 print("PASS Chromium: actual isolated worker repairs distinct Home and In-chat composer/send, two exact tokens, exactly two test clicks, ambiguous control rejected")
 b.close()
