"""Reconstruct the user-supplied live response DOM, including the actual
shared user/assistant content classes and accessible author headings."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
src=Path("/src");loc=json.loads(Path("/locator.json").read_text())
agent=(src/"agent.js").read_text();worker=(src/"worker.js").read_text()
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
raw='{"content":"سلام! ممنونم، خوبم. تو چطوری؟ چه خبر؟ 😊","tool_calls":[]}'
expected="```json\n"+raw+"\n```"
html='''<html><body><main><div role="region" aria-label="Conversation" class="thread-scroll-container"><div id="turns" class="eQ550zsq"></div></div><textarea id="composer"></textarea><button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button></main><style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}.select-none{user-select:none}</style></body></html>'''
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 page=b.new_page(viewport={"width":1200,"height":900});page.set_default_timeout(10000)
 page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body=html))
 page.goto("http://localhost/")
 page.evaluate("""()=>{
  window.turns=document.querySelector('#turns');
  window.addMessage=(author,html)=>{const branch=document.createElement('div');branch.className='BQZwFn7g';branch.innerHTML='<span></span><div><h4 class="sr-only"></h4><div><div class="group flex min-w-0 flex-col"><div class="rZKhxa00"></div></div></div></div>';branch.querySelector('h4').textContent=author;branch.querySelector('.rZKhxa00').innerHTML=html;turns.append(branch);return branch};
  window.codeHTML=value=>{let pre=document.createElement('pre');pre.className='m-0 flex-1 cursor-text Cg8AgN7r whitespace-pre';let code=document.createElement('code');for(const t of value.split(/(?=["{}:,])|(?<=["{}:,])/)){const span=document.createElement('span');span.textContent=t;code.append(span)}pre.append(code);return '<div class="my-4 first:mt-0 last:mb-0 empty:hidden"><div class="[--entity-prose-inset:0px]"><div></div><div class="relative TFj9W2Xc ojZscXXx"><div class="JtuR4yVf VU2sKvrb gSfftCx9"><div><div class="zu1QM337"><div class="relative iW7ipzd2 w-full min-w-0"><div class="flex items-center font-sans text-sm select-none KWWActt8"><svg></svg><div class="min-w-0 truncate flex-1">JSON</div><div><button>Copy</button></div></div><div class="[container-type:inline-size] relative"><div class="EYx4bdtL w-full overflow-x-hidden"><div class="relative z-0 flex max-w-full ALA6463g" dir="ltr"><div class="chatgpt-code-scrollport flex w-full">'+pre.outerHTML+'</div></div></div><button aria-hidden="true">Scroll to bottom</button></div></div></div></div></div></div></div><div class="contents"></div></div>'};
  window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}}
 }""")
 page.add_script_tag(content=agent)
 page.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>window.agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 """+run_chat+"""
 window.chatTest=async args=>{const events=[];const answer=await runChat({streamId:'fixture'},args,(type,data)=>events.push({type,...data}));return {answer,events}}
 """)
 def locator(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc,"input":locator("#composer","textarea","input"),"send":locator("#send","button","send"),"stop":locator("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3}}
 # User and assistant share all content classes and no data-author attributes.
 page.evaluate("""raw=>{addMessage('You said:You','<p class="XNsZXWPz bN9CK1dB">USER TEXT</p>'+codeHTML('{"content":"USER EXAMPLE","tool_calls":[]}'));addMessage('ChatGPT said:ChatGPT',codeHTML(raw))}""",raw)
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert [r["text"] for r in snap["responses"]]==[expected],snap
 assert snap["phase"]=="chat" and snap["responseDiagnostics"]["heading_assistants"]==1,snap
 assert page.evaluate("loc=>__wbTools.testLocator(loc,0,false)",loc)["preview"]==expected
 # Multiple turns, full ordinary answer, no dependency on generated CSS classes.
 page.evaluate("""()=>{addMessage('You said:You','<p>New question</p>');addMessage('ChatGPT said:ChatGPT','<p>First paragraph</p><p>Second paragraph</p>');document.querySelectorAll('.rZKhxa00').forEach(e=>e.className='completely-different-class')}""")
 assert [r["text"] for r in page.evaluate("args=>rpc('chat_snapshot',args)",args)["responses"]]==[expected,"First paragraph\n\nSecond paragraph"]
 # Fresh home, author heading establishes chat even before answer.
 page.evaluate("""()=>{turns.replaceChildren();addMessage('You said:You','<p class="XNsZXWPz bN9CK1dB">Only user</p>')}""")
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert snap["phase"]=="chat" and snap["responses"]==[],snap
 # Entire worker lifecycle: no matching response selector, prompt contains
 # a protocol example, then a different renderer emits JSON.
 page.evaluate("""raw=>{turns.replaceChildren();document.querySelector('#send').onclick=()=>{const field=document.querySelector('#composer');const p=document.createElement('p');p.textContent=field.value;addMessage('You said:You',p.outerHTML+codeHTML('{"content":"USER EXAMPLE","tool_calls":[]}'));field.value='';document.querySelector('#stop').hidden=false;setTimeout(()=>{addMessage('ChatGPT said:ChatGPT',codeHTML(raw));document.querySelector('#stop').hidden=true},120)}}""",raw)
 outcome=page.evaluate("args=>chatTest(args)",{**args,"prompt":"Hello, example JSON: {"+'"content":"USER EXAMPLE","tool_calls":[]}'})
 assert outcome["answer"]==expected,outcome
 assert any(e["type"]=="rpc_delta" and e["text"]==expected for e in outcome["events"]),outcome
 print("PASS: user-supplied DOM, accessible author roles, user exclusion, header stripping, exact JSON, class changes, full prose, chat phase and complete worker lifecycle")
 b.close()
