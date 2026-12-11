"""Reproduce the deployed site's author, reasoning disclosure and answer DOM."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src")
agent=(src/"agent.js").read_text()
worker=(src/"worker.js").read_text()
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 page=b.new_page(viewport={"width":1000,"height":800})
 page.set_default_timeout(10000)
 page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><main><section id="messages"></section></main><textarea id="composer"></textarea><button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button></body></html>'))
 page.goto("http://localhost/")
 page.evaluate("""()=>{
 window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}};
 window.add=(label,content,open=true)=>{const a=document.createElement('article');a.className='message message-assistant';a.innerHTML='<div class="message-body"><p class="message-label"></p><details class="reasoning"><summary>Reasoning</summary><pre class="reasoning-text">Example analysis with a token MODEL-FAKE0000</pre></details><p class="message-text"></p></div>';a.querySelector('.message-label').textContent=label;a.querySelector('details').open=open;a.querySelector('.message-text').textContent=content;document.querySelector('#messages').append(a);return a};
 }""")
 page.add_script_tag(content=agent)
 page.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 """+run_chat+"""
 window.chatTest=async args=>{const events=[];const answer=await runChat({streamId:'fixture'},args,(type,data)=>events.push({type,...data}));return {answer,events}}
 """)
 def locator(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 loc={**locator("article.message.message-assistant","article","response"),"response_pattern":{"kind":"branch","scope":"#messages","anchor":":scope > article.message-assistant","label":None}}
 args={"elements":{"response":loc,"input":locator("#composer","textarea","input"),"send":locator("#send","button","send"),"stop":locator("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3}}
 page.evaluate("()=>{add('Arbitrary model','MODEL-018EE870');add('Other model','Second response',false)}")
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert [r["text"] for r in snap["responses"]]==["MODEL-018EE870","Second response"],snap
 assert page.evaluate("loc=>__wbTools.testLocator(loc,0,false).preview",loc)=="Second response"
 page.evaluate("""()=>{document.querySelector('#messages').replaceChildren();const a=add('Any model','');a.querySelector('.message-text').innerHTML='<span class="thinking-indicator" aria-label="Model is reasoning"><span>...</span></span>'}""")
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert snap["responses"]==[] and snap["thinking"],snap
 # Arbitrary headings, literal reasoning words, code and unrelated details
 # remain final-answer content.
 page.evaluate("""()=>{const a=document.querySelector('article');a.querySelector('.message-text').outerHTML='<div class="message-text"><h3>Thinking</h3><p>Reasoning is useful.</p><pre><code>thinking = true</code></pre><details open><summary>More info</summary><p>Keep this too.</p></details></div>';a.querySelector('details.reasoning').className='unknown-renderer'}""")
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 result=snap["responses"][0]["text"]
 assert "#""## Thinking" in result and "Reasoning is useful." in result and "thinking = true" in result and "Keep this too." in result and "MODEL-FAKE" not in result,snap
 # Run the actual worker from submission through exact validation result.
 page.evaluate("""()=>{document.querySelector('#messages').replaceChildren();document.querySelector('#send').onclick=()=>{document.querySelector('#composer').value='';document.querySelector('#stop').hidden=false;const a=add('Any model','');setTimeout(()=>{a.querySelector('.message-text').textContent='MODEL-018EE870';document.querySelector('#stop').hidden=true},200)}}""")
 out=page.evaluate("args=>chatTest(args)",{**args,"prompt":"Reply with exactly: MODEL-018EE870","validation_expected":"MODEL-018EE870"})
 assert out["answer"]=="MODEL-018EE870",out
 assert any(e["type"]=="rpc_delta" and e["text"]=="MODEL-018EE870" for e in out["events"]),out
 print("PASS captured assistant branch: author metadata excluded, open/closed reasoning separated, no premature answer, ordinary prose retained, exact validation")
 b.close()
