"""Actual agent snapshots and worker send-confirmation loop; no live provider."""
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src");agent=(src/"agent.js").read_text();worker=(src/"worker.js").read_text()
helpers=worker[worker.index("const responseJournal=new Map();"):worker.index("async function rpc(ws,m){")]
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True);p=b.new_page(viewport={"width":1000,"height":800});p.set_default_timeout(12000)
 p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><main><div role="log" id="messages"></div></main><textarea id="composer"></textarea><button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button><div role="alert" id="alert" hidden></div></body></html>'))
 p.goto("http://localhost/")
 p.evaluate("""()=>{window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}};window.turns=document.querySelector('#messages');window.clicks=0;window.errorText='The message you submitted was too long, please edit it and resubmit.';window.add=(role,text)=>{const a=document.createElement('article');a.setAttribute('data-message-author-role',role);a.className=role;a.innerText=text;turns.append(a);return a};add('user','Old request');add('assistant','old answer');}""")
 p.add_script_tag(content=agent)
 p.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 """+helpers+run_chat+"""
 window.chatTest=async args=>{const job={streamId:'fixture',conversationKey:'conversation_fixture',tab:1,origin:location.origin};try{return {answer:await runChat(job,args,()=>{})}}catch(e){return {error:e.message,attempted:job.submissionAttempted}}};
 """)
 def loc(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc("article.assistant","article","response"),"input":loc("#composer","textarea","input"),"send":loc("#send","button","send"),"stop":loc("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3}}
 p.evaluate("""()=>{document.querySelector('#send').onclick=()=>{clicks++;const alert=document.querySelector('#alert');alert.innerText=errorText;alert.hidden=false}}""")
 out=p.evaluate("args=>chatTest(args)",{**args,"prompt":"Rejected long request"})
 assert out=={"error":"message_too_long: confirmed_rejection","attempted":False},out
 assert p.evaluate("clicks")==1
 # A user turn appeared, so the exact alert is not permission to resend.
 p.evaluate("""()=>{document.querySelector('#alert').hidden=true;document.querySelector('#send').onclick=()=>{clicks++;add('user',document.querySelector('#composer').value);const alert=document.querySelector('#alert');alert.innerText=errorText;alert.hidden=false}}""")
 out=p.evaluate("args=>chatTest(args)",{**args,"prompt":"Potentially accepted request"})
 assert out=={"error":"message_too_long: rejection_unverified","attempted":True},out
 assert p.evaluate("clicks")==2
 # An answer merely quoting the same sentence must be returned normally.
 p.evaluate("""()=>{document.querySelector('#alert').hidden=true;document.querySelector('#send').onclick=()=>{clicks++;const field=document.querySelector('#composer');add('user',field.value);field.value='';const answer=add('assistant',errorText);answer.setAttribute('role','alert')}}""")
 out=p.evaluate("args=>chatTest(args)",{**args,"prompt":"Quote the error text"})
 assert out=={"answer":"The message you submitted was too long, please edit it and resubmit."},out
 assert p.evaluate("clicks")==3
 # Two consecutive rejected clicks with the same visible alert rewritten
 # by the site's handler. A prior static alert is not permission to replay.
 p.evaluate("""()=>{const a=document.querySelector('#alert');a.textContent=errorText;a.hidden=false;document.querySelector('#send').onclick=()=>{clicks++;a.textContent=errorText}}""")
 for i in range(2):
  out=p.evaluate("args=>chatTest(args)",{**args,"prompt":"Rejected compact attempt "+str(i)})
  assert out=={"error":"message_too_long: confirmed_rejection","attempted":False},out
 # A remount of an identical alert is not a new rejection. Test the actual
 # observer with a verified click, without waiting the full recovery window.
 p.evaluate("""()=>{const a=document.querySelector('#alert');document.querySelector('#send').onclick=()=>{clicks++;a.replaceWith(a.cloneNode(true))}}""")
 stale=p.evaluate("""async args=>{await rpc('chat_prepare',args);const click=await rpc('chat_submit',args);await new Promise(r=>setTimeout(r,80));const state=await rpc('submission_state',args);return {same:state.lengthEvidence.id===click.lengthWatchId,fresh:state.lengthEvidence.fresh,visible:state.lengthRejected}}""",{**args,"prompt":"Stale alert remount"})
 assert stale=={"same":True,"fresh":False,"visible":True},stale
 # New alert created during input insertion, before click, is also stale.
 p.evaluate("""()=>{const a=document.querySelector('#alert');a.hidden=true;document.querySelector('#composer').oninput=()=>{a.hidden=false};document.querySelector('#send').onclick=()=>{clicks++}}""")
 stale=p.evaluate("""async args=>{await rpc('chat_prepare',args);const click=await rpc('chat_submit',args);await new Promise(r=>setTimeout(r,80));const state=await rpc('submission_state',args);return state.lengthEvidence.fresh}""",{**args,"prompt":"Preclick stale alert"})
 assert stale is False,stale
 print("PASS consecutive refreshed rejection, stale alert remount and pre-click alert do not authorize replay")
 print("PASS real Chromium: fresh exact alert + unchanged composer/no user turn = certified rejection; accepted turn = uncertain; assistant quote is not rejection")
 p.evaluate("()=>{turns.innerHTML='';add('user','Reply with exactly MODEL-1234ABCD');add('assistant','MODEL-1234ABCD')}")
 candidate=p.evaluate("args=>rpc('repair_response_candidate',args)",{**args,"validation_expected":"MODEL-1234ABCD","prompt":"Reply with exactly MODEL-1234ABCD"})
 assert candidate and candidate["role"]=="response",candidate
 assert p.evaluate("args=>rpc('repair_response_candidate',args)",{**args,"validation_expected":"MODEL-00000000"}) is None
 p.evaluate("()=>{turns.innerHTML='';add('user','MODEL-ABCDEF12');add('assistant','MODEL-ABCDEF12')}")
 snap=p.evaluate("args=>rpc('chat_snapshot',args)",{**args,"elements":{**args["elements"],"response":candidate}})
 assert len(snap["responses"])==1,snap["responses"]
 p.evaluate("""()=>{document.querySelector('#composer').value='secret-fixture-message';const btn=document.createElement('button');btn.textContent='SECRET-FIXTURE-UI';document.body.append(btn);const field=document.createElement('input');field.type='password';field.value='SECRET-FIXTURE-PASSWORD';document.body.append(field)}""")
 structure=p.evaluate("args=>rpc('repair_structure',args)",args)
 import json
 assert "secret-fixture" not in json.dumps(structure).lower(),structure
 assert any(x["kind"]=="composer" for x in structure["controls"])
 assert structure["mapping"]["input"]=="available"
 print("PASS bounded real DOM structural inspection excludes input values, arbitrary labels and passwords")
 p.evaluate("""()=>{document.querySelector('#composer').value='secret-fixture-message';const btn=document.createElement('button');btn.textContent='SECRET-FIXTURE-UI';document.body.append(btn);const field=document.createElement('input');field.type='password';field.value='SECRET-FIXTURE-PASSWORD';document.body.append(field)}""")
 structure=p.evaluate("args=>rpc('repair_structure',args)",args)
 import json
 assert "secret-fixture" not in json.dumps(structure).lower(),structure
 assert any(x["kind"]=="composer" for x in structure["controls"])
 assert structure["mapping"]["input"]=="available"
 print("PASS bounded real DOM structural inspection excludes input values, arbitrary labels and passwords")
 print("PASS isolated exact-token response locator discovery and reuse")
 b.close()
