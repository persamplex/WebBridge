"""Actual agent snapshots + worker lifecycle, with virtualization and recovery."""
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src")
agent=(src/"agent.js").read_text();worker=(src/"worker.js").read_text()
helpers=worker[worker.index("const responseJournal=new Map();"):worker.index("async function rpc(ws,m){")]
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);p=b.new_page(viewport={"width":1000,"height":800});p.set_default_timeout(12000)
 p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><main><div role="log" id="messages"></div></main><textarea id="composer"></textarea><button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button></body></html>'))
 p.goto("http://localhost/")
 p.evaluate("""()=>{
 window.journalStorageFixture={};
 window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}},storage:{session:{get:async k=>k===null?structuredClone(journalStorageFixture):{[k]:structuredClone(journalStorageFixture[k])},set:async o=>Object.assign(journalStorageFixture,structuredClone(o)),remove:async ks=>{for(const k of Array.isArray(ks)?ks:[ks])delete journalStorageFixture[k]}}}};
 window.turns=document.querySelector('#messages');window.clicks=0;
 window.add=(role,text)=>{const a=document.createElement('article');a.setAttribute('data-message-author-role',role);a.className=role;a.innerText=text;turns.append(a);return a};
 add('user','Old request');add('assistant','identical answer');add('user','Another old request');add('assistant','other old answer');
 }""")
 p.add_script_tag(content=agent)
 p.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 """+helpers+run_chat+"""
 window.checkpoint=async args=>contextCheckpoint(await rpc('chat_snapshot',{...args,context_check:true}));
 window.chatTest=async args=>{const job={streamId:'fixture',conversationKey:'conversation_fixture',tab:1,origin:location.origin};const events=[];const answer=await runChat(job,args,(type,data)=>events.push({type,...data}));return {answer,events,anchor:job.journal?.anchor,checkpoint:await contextCheckpoint(job.lastSnapshot)}};
 window.recordLostTurn=async args=>{const baseline=await rpc('chat_snapshot',args);const entry=journalEntry(args.turn_token,{conversationKey:'conversation_fixture',tab:1,origin:location.origin},args,baseline);await persistResponseEntry(args.turn_token,entry);responseJournal.clear();return !!entry};
 window.recoverTest=async args=>recoverResponse({conversationKey:'conversation_fixture',tab:1,origin:location.origin},args,()=>{});
 window.durableTest=async args=>{
   const job={streamId:'fixture',conversationKey:'conversation_fixture',tab:1,origin:location.origin};const events=[];
   const answer=await runChat(job,args,(type,data)=>events.push({type,...structuredClone(data)}));
   return {answer,evidence:job.journal.durable,events};
 };
 window.durableRecover=async args=>recoverResponse({conversationKey:'conversation_fixture',tab:999,origin:location.origin},args,()=>{});
 
 """)
 def loc(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc("article.assistant","article","response"),"input":loc("#composer","textarea","input"),"send":loc("#send","button","send"),"stop":loc("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3}}
 cp=p.evaluate("args=>checkpoint(args)",args);assert cp and len(cp)==64,cp
 p.evaluate("""()=>{document.querySelector('#send').onclick=()=>{clicks++;const field=document.querySelector('#composer'),text=field.value;turns.replaceChildren();add('user',text);field.value='';document.querySelector('#stop').hidden=false;setTimeout(()=>{add('assistant','identical answer');document.querySelector('#stop').hidden=true},150)}}""")
 out=p.evaluate("args=>chatTest(args)",{**args,"prompt":"New exact request","turn_token":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","expected_checkpoint":cp})
 assert out["answer"]=="identical answer" and out["anchor"] and out["checkpoint"],out
 assert p.evaluate("clicks")==1
 assert p.evaluate("args=>checkpoint(args)",args)==out["checkpoint"]
 p.evaluate("()=>{document.querySelector('article.user').innerText='Edited user request'}")
 assert p.evaluate("args=>checkpoint(args)",args)!=out["checkpoint"]
 # Same document, explicit submitted author boundary; no Send action during recovery.
 pending={**args,"prompt":"Lost response request","turn_token":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}
 assert p.evaluate("args=>recordLostTurn(args)",pending)
 p.evaluate("""()=>{history.pushState({},'', '/conversation/fixture');add('user','Lost response request');add('assistant','Recovered answer')}""")
 recovered=p.evaluate("args=>recoverTest(args)",pending)
 assert recovered["answer"]=="Recovered answer",recovered
 assert p.evaluate("clicks")==1
 assert p.evaluate("Object.keys(journalStorageFixture).some(k=>k.startsWith('wb_response_journal_'))")
 # Wrong token, wrong tab/document are never used as response evidence.
 try:p.evaluate("args=>recoverTest(args)",{**pending,"turn_token":"cccccccc-cccc-cccc-cccc-cccccccccccc"})
 except Exception as e:assert "Original response evidence unavailable" in str(e)
 else:raise AssertionError("Unexpected recovery")
 # A stale checkpoint must fail before Send, including a changed user turn.
 try:p.evaluate("args=>chatTest(args)",{**args,"prompt":"Do not send this","turn_token":"dddddddd-dddd-dddd-dddd-dddddddddddd","expected_checkpoint":cp})
 except Exception as e:assert "Context checkpoint changed" in str(e)
 else:raise AssertionError("Unexpected submission")
 assert p.evaluate("clicks")==1
 # New durable protocol: capture before Send, anchor after submission.
 p.evaluate("""()=>{turns.replaceChildren();add('user','Prior user');add('assistant','Prior answer');document.querySelector('#send').onclick=()=>{clicks++;const f=document.querySelector('#composer');add('user',f.value);f.value='';history.pushState({},'', '/conversation/durable');add('assistant','Durable response')}}""")
 durable={**args,"prompt":"Exact durable prompt","turn_token":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee","durable_recovery":True}
 out=p.evaluate("args=>durableTest(args)",durable)
 assert out["answer"]=="Durable response" and out["evidence"]["anchor"],out
 before=next(e for e in out["events"] if e.get("recovery_evidence"))["recovery_evidence"]
 assert before.get("anchor") is None and len(before["before"])==1,before
 # Recreate document, clear all extension-local records, change DOM and locator.
 p.evaluate("()=>{responseJournal.clear();journalStorageFixture={}}")
 p.reload()
 p.evaluate("""()=>{window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}},storage:{session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};window.turns=document.querySelector('#messages');for(const [role,text] of [['user','Prior user'],['assistant','Prior answer'],['user','Exact durable prompt'],['assistant','Durable response']]){const n=document.createElement('section');n.dataset.messageAuthorRole=role;n.innerText=text;turns.append(n)}}""")
 p.add_script_tag(content=agent)
 p.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);
 """+helpers+"""
 window.durableRecover=async args=>recoverResponse({conversationKey:'conversation_fixture',tab:999,origin:location.origin},args,()=>{});
 """)
 # Exact original URL, changed document/tab/node IDs, changed response locator.
 recovered=p.evaluate("args=>durableRecover(args)",{**durable,"elements":{**args["elements"],"response":loc("#missing","article","response")},"recovery_evidence":out["evidence"],"recovery_prompt":durable["prompt"]})
 assert recovered["answer"]=="Durable response",recovered
 # The same prompt in a different conversation or with changed predecessor
 # is not evidence. Verify the matching predicate without a 22s wait.
 assert p.evaluate("async args=>{const snap=await rpc('chat_snapshot',args);return !verifiedAppend(['bad'],await durableProof(snap))}",durable)
 # The current mapping does not resolve an unmarked assistant answer.
 # A previously captured original locator may recover it, but only against
 # the same exact user hash chain and anchored conversation URL.
 p.evaluate("""()=>{for(const n of document.querySelectorAll('[data-message-author-role=assistant]')){n.removeAttribute('data-message-author-role');n.className='original-answer'}}""")
 original_elements={**args["elements"],"response":loc(".original-answer","section","response")}
 current_elements={**args["elements"],"response":loc("#missing","article","response")}
 recovered=p.evaluate("args=>durableRecover(args)",{**durable,"session":{**args["session"],"semantic_fallback":False},"elements":current_elements,"original_elements":original_elements,"recovery_evidence":out["evidence"],"recovery_prompt":durable["prompt"]})
 assert recovered["answer"]=="Durable response",recovered
 print("PASS original mapping fallback after reload and changed DOM; exact anchored user chain; no Send")
 print("PASS durable recovery after reload, storage loss, new tab identity, changed locator and DOM")
 print("PASS actual DOM/worker: same-text new response after virtualization, exact checkpoint, changed user detection, read-only recovery, wrong token rejection, no send on stale checkpoint")
 b.close()
