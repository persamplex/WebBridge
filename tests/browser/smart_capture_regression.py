"""One sample teaches a persisted response boundary; reload and replace markup."""
from pathlib import Path
import json
from playwright.sync_api import sync_playwright
src=Path("/src")
html='''<html><body><main><div role="log" id="conversation" style="margin-top:320px"><div id="turns"></div></div><textarea id="composer"></textarea><button id="send">Send</button></main><style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}</style></body></html>'''
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 page=b.new_page(viewport={"width":1200,"height":1000});page.set_default_timeout(7000)
 page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body=html))
 def boot():
  page.goto("http://localhost/")
  page.evaluate("""()=>{window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}};window.turns=document.querySelector('#turns');window.add=(label,content)=>{const branch=document.createElement('article');branch.innerHTML='<div><h4 class="sr-only"></h4><div class="shared"><div class="body"></div></div></div>';branch.querySelector('h4').textContent=label;branch.querySelector('.body').innerHTML=content;turns.append(branch);return branch}}""")
  page.add_script_tag(content=(src/"i18n.js").read_text())
  page.add_script_tag(content=(src/"agent.js").read_text())
  page.evaluate("""()=>{window.rpc=(command,args)=>new Promise((resolve,reject)=>agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result)))}""")
 def capture(css,manual=False):
  page.evaluate("""manual=>{window.captured=null;agentListener({type:'studio_local',operation:'local_capture',language:'en',data:{role:'response',manual,captureScope:'chat',elements:{}}},{id:'fixture'},r=>window.captured=r)}""",manual)
  page.locator(css).hover(position={"x":5,"y":5})
  panel=page.locator('div[data-webbridge-ui="capture"]').filter(has=page.get_by_role("button",name="Select highlighted"))
  assert "Learned" in panel.inner_text() if not manual else True,panel.inner_text()
  page.get_by_role("button",name="Select highlighted",exact=True).click()
  return page.evaluate("window.captured")["result"]
 boot()
 # Unknown localized author label deliberately not in headingAuthor().
 page.evaluate("""()=>{add('Visitor said','<p>My question</p>');add('Atlas response','<p id="sample">A short reply</p>')}""")
 loc=capture("#sample")
 assert loc["response_pattern"]["kind"]=="heading" and loc["response_pattern"]["label"]=="Atlas response",loc
 assert "A short reply" not in json.dumps(loc),loc
 # Entire new page, all generated classes and heading wrappers changed.
 boot()
 page.evaluate("""()=>{add('Visitor said','<pre><code>{"content":"USER"}</code></pre>');add('Atlas response','<div><div><header>JSON</header><div><pre><code>{"content":"Hello","tool_calls":[]}</code></pre></div></div></div>');add('Visitor said','<p>More</p>');add('Atlas response','<p>First</p><p>Second</p><table><tr><th>A</th></tr><tr><td>1</td></tr></table>');document.querySelectorAll('.shared,.body').forEach(e=>e.className='different')}""")
 args={"elements":{"response":loc},"session":{"home_url":"http://localhost/"}}
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",args)
 texts=[r["text"] for r in snap["responses"]]
 assert len(texts)==2 and texts[0]=='```json\n{"content":"Hello","tool_calls":[]}\n```' and "First\n\nSecond" in texts[1] and "| A |" in texts[1],snap
 # No matching response after user message: do not fall back to shared CSS.
 page.evaluate("()=>{turns.replaceChildren();add('Visitor said','<p>User only</p>')}")
 assert page.evaluate("args=>rpc('chat_snapshot',args)",args)["responses"]==[]
 # Unmarked collection: learn role-distinct sibling branch from one reply.
 boot()
 page.evaluate("""()=>{turns.innerHTML='<div class="visitor"><p>Question</p></div><div class="agent-message"><div><p id="sample">Sample</p></div></div>'}""")
 loc=capture("#sample")
 assert loc["response_pattern"]["kind"]=="branch",loc
 boot()
 page.evaluate("""()=>{turns.innerHTML='<div class="visitor"><p>User</p></div><div class="agent-message"><section><pre><code>{"content":"Answer","tool_calls":[]}</code></pre></section></div>'}""")
 snap=page.evaluate("args=>rpc('chat_snapshot',args)",{"elements":{"response":loc},"session":{"home_url":"http://localhost/"}})
 assert len(snap["responses"])==1 and '"content":"Answer"' in snap["responses"][0]["text"],snap
 print("PASS one-sample learned unknown author and unmarked distinct branch; persisted pattern on fresh document; code-only, prose, tables; no user reply")
 b.close()
