from pathlib import Path
import json,os
from playwright.sync_api import sync_playwright
src=Path("/src")
loc=json.loads(Path("/locator.json").read_text())
agent=(src/"agent.js").read_text()
worker=(src/"worker.js").read_text()
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 page=b.new_page(viewport={"width":1200,"height":900});page.set_default_timeout(10000)
 page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body='<html><body><textarea id="composer"></textarea><button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button></body></html>'))
 page.goto("http://localhost/")
 page.evaluate("""loc=>{
   const parts=loc.selectors[0].split(' > '), i=parts.indexOf('div');
   window.buildPath=(parent,parts)=>{for(const segment of parts){const [_,tag,n]=segment.match(/^([a-z]+):nth-of-type\((\d+)\)$/);let children=[...parent.children].filter(e=>e.localName===tag);while(children.length<Number(n)){const c=document.createElement(tag);parent.append(c);children.push(c)}parent=children[Number(n)-1]}return parent};
   window.turns=buildPath(document.body,parts.slice(1,i));
   window.addText=t=>{const branch=document.createElement('div');turns.append(branch);const leaf=buildPath(branch,parts.slice(i+1));leaf.className='XNsZXWPz bN9CK1dB';leaf.textContent=t;return branch};
   window.addCode=(value,mode='pre')=>{const branch=document.createElement('div');turns.append(branch);const box=document.createElement('section');branch.append(box);const title=document.createElement('header');title.textContent='JSON';box.append(title);const c=document.createElement(mode==='pre'?'pre':'div');box.append(c);if(mode==='pre'){const code=document.createElement('code');code.className='language-json';code.textContent=value;c.append(code)}else{c.setAttribute('data-language','json');for(const ch of value){const s=document.createElement('span');s.textContent=ch;c.append(s)}}return branch};
   window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}}
 }""",loc)
 page.add_script_tag(content=agent)
 page.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>window.agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)));
 const pause=ms=>new Promise(r=>setTimeout(r,ms));const checkJob=()=>{};const agentCall=(job,command,args)=>rpc(command,args);const waitStreamChange=async(job,ms)=>pause(ms);
 """+run_chat+"""
 window.chatTest=async args=>{const events=[];const answer=await runChat({streamId:'fixture'},args,(type,data)=>events.push({type,...data}));return {answer,events}}
 """)
 def locator(css,tag,role):return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
 args={"elements":{"response":loc,"input":locator("#composer","textarea","input"),"send":locator("#send","button","send"),"stop":locator("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3}}
 value='{"content":"سلام! خوبم","tool_calls":[]}'
 expected='```json\n'+value+'\n```'
 page.evaluate("value=>addCode(value)",value)
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert [r["text"] for r in snap["responses"]]==[expected],snap
 page.evaluate("()=>{turns.replaceChildren();addText('Previous plain answer')}")
 page.evaluate("value=>addCode(value,'div')",value)
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 assert [r["text"] for r in snap["responses"]]==["Previous plain answer",expected],snap
 # No author marker on the user message, and its prompt contains a JSON
 # example. Neither it nor a sidebar code block may be returned.
 prompt='Current task and schema example: {"content":"USER EXAMPLE","tool_calls":[]}'
 page.evaluate("""({prompt,value})=>{turns.replaceChildren();const u=addCode('{"content":"USER EXAMPLE","tool_calls":[]}');u.prepend(document.createTextNode(prompt));addCode(value);const outside=document.createElement('pre');outside.textContent='{"content":"SIDEBAR","tool_calls":[]}';document.body.append(outside)}""",dict(prompt=prompt,value=value))
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",{**args,"prompt":prompt})
 assert [r["text"] for r in snap["responses"]]==[expected],snap
 # End-to-end worker cycle on a fresh page with the same production locator.
 page.evaluate("""value=>{turns.replaceChildren();document.querySelector('#send').onclick=()=>{const field=document.querySelector('#composer');const user=document.createElement('div');user.textContent=field.value;turns.append(user);field.value='';document.querySelector('#stop').hidden=false;setTimeout(()=>{addCode(value,'div');document.querySelector('#stop').hidden=true},120)}}""",value)
 result=page.evaluate("args=>chatTest(args)",{**args,"prompt":prompt})
 assert result["answer"]==expected,result
 assert any(e["type"]=="rpc_delta" and e["text"]==expected for e in result["events"]),result
 print("PASS exact 48-part production selector, wrapper divergence of 15 levels, PRE and custom code, unmarked prompt rejection, sidebar exclusion, full worker lifecycle")
 b.close()
