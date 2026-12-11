"""Measure identical snapshot work before/after, with actual Chromium DOM."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import json
new=Path("/src/agent.js").read_text();old=Path("/baseline/agent.js").read_text()
def loc(css,tag,role):
 return {"selectors":[css],"tag":tag,"role":role,"phase":"any","detection":"strict"}
args={"elements":{"input":loc("#composer","textarea","input"),"send":loc("#send","button","send"),"response":loc("article.assistant","article","response")},"session":{"home_url":"http://localhost/"},"prompt":"Latest request","turn_token":"fixture","durable_recovery":True}
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 def run(source):
  p=b.new_page(viewport={"width":1000,"height":800})
  history="".join('<article data-message-author-role="user">Request '+str(i)+'</article><article class="assistant" data-message-author-role="assistant"><p>Answer '+str(i)+'</p><ul><li>one</li><li>two</li></ul></article>' for i in range(25))
  p.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body="<html><body><main><div role='log'>"+history+"<article data-message-author-role='user'>Latest request</article><article class='assistant' data-message-author-role='assistant'><p>Last answer</p></article></div><textarea id='composer'></textarea><button id='send' aria-label='Send'>Send</button><div data-webbridge-ui id='own'></div></main></body></html>"))
  p.goto("http://localhost/")
  p.evaluate("""()=>{window.notices=0;window.chrome={runtime:{id:'fixture',sendMessage:async m=>{if(m.type==='agent_stream_changed')notices++},onMessage:{addListener:fn=>window.agentListener=fn}}};window.count={doc:0,element:0};for(const [proto,k] of [[Document.prototype,'doc'],[Element.prototype,'element']]){const original=proto.querySelectorAll;proto.querySelectorAll=function(...args){count[k]++;return original.apply(this,args)}}}""")
  p.add_script_tag(content=source)
  p.evaluate("""()=>{window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)))}""")
  # Warm up both implementations, then count identical synchronous reads.
  p.evaluate("args=>rpc('chat_snapshot',args)",args)
  out=p.evaluate("""async args=>{count={doc:0,element:0};let start=performance.now(),snap;for(let i=0;i<5;i++)snap=await rpc('chat_snapshot',args);return {count:{...count},ms:performance.now()-start,responses:snap.responses.map(x=>x.text),turn:snap.turnProof.latestText,proof:snap.durableProof,phase:snap.phase}}""",args)
  p.evaluate("()=>document.querySelector('article.assistant:last-child p').textContent='Updated last answer'")
  changed=p.evaluate("args=>rpc('chat_snapshot',args)",args)
  assert changed["responses"][-1]["text"]=="Updated last answer"
  p.evaluate("args=>rpc('stream_watch_start',{...args,watch_id:'fixture'})",args)
  p.evaluate("()=>{notices=0;document.querySelector('#own').textContent='webbridge UI update'}")
  p.wait_for_timeout(150)
  own=p.evaluate("notices")
  p.evaluate("()=>{notices=0;document.querySelector('article.assistant:last-child p').textContent='Stream update'}")
  p.wait_for_timeout(150)
  assert p.evaluate("notices")>=1
  p.close()
  return out,own
 baseline,old_own=run(old);current,new_own=run(new)
 for key in ("responses","turn","proof","phase"):assert baseline[key]==current[key],key
 assert current["count"]["doc"]<baseline["count"]["doc"],(baseline["count"],current["count"])
 assert new_own==0,(old_own,new_own)
 print("Identical 26-turn snapshots; before",baseline["count"],round(baseline["ms"],1),"ms; after",current["count"],round(current["ms"],1),"ms; own UI wakes",old_own,"->",new_own)
 print("PASS snapshot equivalence, fresh mutation, observer filtering")
 b.close()
