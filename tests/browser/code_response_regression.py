"""Real Chromium regression: saved positional response on old turn, fresh tab,
rich responses, and actual worker completion for the internal model validation."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os,json
root=Path(os.environ.get("WEBBRIDGE_TEST_SOURCE","/src"))
agent=(root/"agent.js").read_text()
worker=(root/"worker.js").read_text()
run_chat=worker[worker.index("function freshLengthRejection("):worker.index("\nasync function startSession(",worker.index("async function runChat("))]
# Same structural failure as the recorded production selector: the turn number
# is the only changing segment, and all descendant levels are invariant.
prefix="body > main:nth-of-type(1) > div:nth-of-type(1) > div:nth-of-type(1)"
tail=" > div:nth-of-type(1)"*6
path=prefix+" > div:nth-of-type(5)"+tail
loc={"role":"response","tag":"div","selectors":[path],"phase":"chat","custom_control":True,"detection":"strict","hints":[]}
HTML="""<!doctype html><html><body><main><div><div id="turns"></div></div></main>
<textarea id="composer" placeholder="Message"></textarea>
<button id="send" aria-label="Send">Send</button><button id="stop" aria-label="Stop" hidden>Stop</button>
<script>
const turns=document.querySelector('#turns');
function appendAnswer(html){
 let e=document.createElement('div');e.className='answer-branch';turns.append(e);
 for(let i=0;i<6;i++){const c=document.createElement('div');e.append(c);e=c}
 e.innerHTML=html;return e;
}
function appendUser(text){const e=document.createElement('div');e.className='user-branch';e.innerText=text;turns.append(e)}
window.seed=()=>{
 turns.replaceChildren();appendAnswer('<p>Old first</p>');appendUser('Old question');
 appendAnswer('<p>Old third</p>');appendUser('Another old question');
 appendAnswer('<p>Old fifth</p>');
};
document.querySelector('#send').onclick=()=>{
 const field=document.querySelector('#composer'),raw=field.value;
 field.value='';appendUser(raw);document.querySelector('#stop').hidden=false;
 setTimeout(()=>{
   const answer=raw.startsWith('Reply with exactly: ')?raw.slice(20):'new answer';
   appendAnswer('<p>'+answer+'</p>');document.querySelector('#stop').hidden=true
 },120);
};
window.seed();
</script></body></html>"""
def locator(css,tag,role):
    return {"role":role,"tag":tag,"selectors":[css],"phase":"any","custom_control":False,"detection":"strict","hints":[]}
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    page=browser.new_page(viewport={"width":1200,"height":900})
    page.set_default_timeout(7000)
    page.route("http://localhost/**",lambda r:r.fulfill(status=200,content_type="text/html",body=HTML))
    page.goto("http://localhost/")
    page.evaluate("""() => {window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}}}""")
    page.add_script_tag(content=agent)
    page.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>{
        window.agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result))
      });
      const pause=ms=>new Promise(r=>setTimeout(r,ms));
      const checkJob=()=>{};
      const agentCall=(job,command,args)=>window.rpc(command,args);
      const waitStreamChange=async(job,ms)=>pause(ms);
      """+run_chat+"""
      window.chatTest=async args=>{const events=[];const answer=await runChat({streamId:'fixture'},args,(type,data)=>events.push({type,...data}));return {answer,events}}
    """)
    args={"elements":{"response":loc,"input":locator("#composer","textarea","input"),"send":locator("#send","button","send"),"stop":locator("#stop","button","stop")},"session":{"home_url":"http://localhost/","quiet_seconds":3,"strict_completion":False}}
    def snap():return page.evaluate("args=>window.rpc('chat_snapshot',args)",args)
    assert [r["text"] for r in snap()["responses"]]==["Old first","Old third","Old fifth"],snap()
    page.evaluate("""()=>{appendUser('NEW QUESTION');appendAnswer('<p>Fresh text</p><pre><code class="language-js">const x = "value";</code></pre><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><p>Last paragraph</p>')}""")
    newest=snap()["responses"][-1]["text"]
    assert all(x in newest for x in ("Fresh text","const x = \"value\";","| A | B |","Last paragraph")),newest
    assert "NEW QUESTION" not in newest and "Old fifth" not in newest
    result=page.evaluate("loc=>window.__wbTools.testLocator(loc,0,false)",loc)
    assert result["count"]==4 and "Fresh text" in result["preview"],result
    # Reproduce the actual production capture (scoped p:nth-of-type(1)
    # plus a generic paragraph class and the original positional path).
    args["elements"]["response"]={**loc,"tag":"p","selectors":[path.replace("div:nth-of-type(5)","div")+" > p:nth-of-type(1)","p.fragment",path+" > p:nth-of-type(1)"]}
    page.evaluate("""()=>{turns.replaceChildren();appendAnswer('<p class="fragment">Old answer one</p>');appendUser('Old question');appendAnswer('<p class="fragment">Old answer three</p>');appendUser('Other question');appendAnswer('<p class="fragment">Old answer five</p>');appendUser('Latest user');appendAnswer('<p class="fragment">Opening paragraph</p><p class="fragment">Middle paragraph</p><p class="fragment">Final paragraph</p>')}""")
    texts=[r["text"] for r in snap()["responses"]]
    assert len(texts)==4,texts
    assert texts[-1]=="Opening paragraph\n\nMiddle paragraph\n\nFinal paragraph",texts
    page.evaluate("""()=>{appendUser('Code question');appendAnswer('<div><pre><code class="language-wb-tool-execute">return search({query: "ssh"});</code></pre></div>')}""")
    texts=[r["text"] for r in snap()["responses"]]
    assert len(texts)==5 and texts[-1]=='```wb-tool-execute\nreturn search({query: "ssh"});\n```',texts
    args["elements"]["response"]=loc
    # Real failure variant: the code renderer changes the last four wrapper
    # levels, so even the recorded paragraph's parent does not exist.
    args["elements"]["response"]={**loc,"tag":"p","selectors":[path.replace("div:nth-of-type(5)","div")+" > p:nth-of-type(1)","p.fragment",path+" > p:nth-of-type(1)"]}
    page.evaluate("""()=>{turns.replaceChildren();const u=document.createElement('div');u.dataset.role='user';turns.append(u);let p=u;for(let i=0;i<6;i++){const c=document.createElement('div');p.append(c);p=c}p.innerHTML='<pre><code>{"content":"USER EXAMPLE","tool_calls":[]}</code></pre>';let e=document.createElement('div');e.className='answer-branch';turns.append(e);for(let i=0;i<3;i++){const c=document.createElement('div');e.append(c);e=c}e.innerHTML='<section><header>JSON</header><button>Copy</button><pre><code class="language-json"><span>{"content":"سلام! خوبم","tool_calls":[]}</span></code></pre></section>'}""")
    snapcode=snap()
    assert len(snapcode["responses"])==1,snapcode
    assert snapcode["responses"][0]["text"]=='```json\n{"content":"سلام! خوبم","tool_calls":[]}\n```',snapcode
    # Literal tool with a code-only renderer and data-language attribute.
    page.evaluate("""()=>{turns.querySelector('.answer-branch pre').outerHTML='<pre data-language="wb-tool-execute"><code>return search({query: "ssh"});</code></pre>'}""")
    assert snap()["responses"][-1]["text"]=='```wb-tool-execute\nreturn search({query: "ssh"});\n```',snap()
    # Complete worker lifecycle: no matching paragraph before or after send.
    page.evaluate("""()=>{turns.replaceChildren();document.querySelector('#send').onclick=()=>{
      document.querySelector('#composer').value='';appendUser('request');
      document.querySelector('#stop').hidden=false;
      setTimeout(()=>{let e=document.createElement('div');e.className='answer-branch';turns.append(e);
       for(let i=0;i<3;i++){const c=document.createElement('div');e.append(c);e=c}
       e.innerHTML='<section><header>JSON</header><pre><code class="language-json">{"content":"Complete response","tool_calls":[]}</code></pre></section>';
       document.querySelector('#stop').hidden=true
      },120)
    }}""")
    outcome=page.evaluate("args=>window.chatTest(args)",{**args,"prompt":"Test a code-only response"})
    assert outcome["answer"]=='```json\n{"content":"Complete response","tool_calls":[]}\n```',outcome
    assert any(e["type"]=="rpc_delta" and "Complete response" in e["text"] for e in outcome["events"]),outcome
    page.goto("http://localhost/")
    page.evaluate("""() => {window.chrome={runtime:{id:'fixture',sendMessage:async()=>{},onMessage:{addListener:fn=>window.agentListener=fn}}}}""")
    page.add_script_tag(content=agent)
    page.add_script_tag(content="""window.rpc=(command,args)=>new Promise((resolve,reject)=>{
        window.agentListener({type:'agent_command',command,args},{id:'fixture'},r=>r.error?reject(Error(r.error)):resolve(r.result))
      });
      const pause=ms=>new Promise(r=>setTimeout(r,ms));
      const checkJob=()=>{};
      const agentCall=(job,command,args)=>window.rpc(command,args);
      const waitStreamChange=async(job,ms)=>pause(ms);
      """+run_chat+"""
      window.chatTest=async args=>{const events=[];const answer=await runChat({streamId:'fixture'},args,(type,data)=>events.push({type,...data}));return {answer,events}}
    """)
    args["elements"]["response"]=loc
    # Fresh conversation: the saved fifth branch does not exist.
    page.evaluate("turns.replaceChildren();appendUser('A question');appendAnswer('<p>First fresh answer</p>')")
    assert [r["text"] for r in snap()["responses"]]==["First fresh answer"],snap()
    # Actual runChat, real composer and Send, unique token, active Stop then idle.
    for expected in ("MODEL-A1B2C3D4","MODEL-11223344"):
        outcome=page.evaluate("args=>window.chatTest(args)",{**args,"prompt":"Reply with exactly: "+expected,"validation_expected":expected})
        assert outcome["answer"]==expected,outcome
        assert any(e["type"]=="rpc_delta" and e["text"]==expected for e in outcome["events"]),outcome
    # Repeated old token must not be accepted as a fresh response without a new row.
    # Semantic root promotion should retain code and paragraphs when a paragraph was mapped.
    page.evaluate("""()=>{turns.replaceChildren();const e=appendAnswer('<p class="fragment">First</p><pre><code>let a=1;</code></pre><p class="fragment">Last</p>');e.dataset.role='assistant'}""")
    args["elements"]["response"]={**loc,"tag":"p","selectors":["p.fragment"]}
    answer=snap()["responses"][-1]["text"]
    assert all(x in answer for x in ("First","let a=1;","Last")),answer
    # Non-semantic rich text container: normal capture picks the entire answer.
    page.evaluate("document.querySelector('[data-role=assistant]').removeAttribute('data-role')")
    page.evaluate("""()=>{window.captured=null;window.agentListener({type:'studio_local',operation:'local_capture',language:'en',data:{role:'response',manual:false,captureScope:'chat',elements:{}}},{id:'fixture'},r=>window.captured=r)}""")
    page.locator("p.fragment").first.hover(position={"x":5,"y":5})
    page.get_by_role("button",name="Select highlighted",exact=True).click()
    selected=page.evaluate("window.captured")["result"]
    assert selected["tag"]=="div",selected
    assert selected["selectors"],selected
    # First-time capture: no old answer exists, but an observed sibling and
    # stable message-branch class allow a reusable selector without recapture.
    page.evaluate("turns.replaceChildren();appendUser('First question');appendAnswer('<p>First mapped answer</p>')")
    page.evaluate("""()=>{window.captured=null;window.agentListener({type:'studio_local',operation:'local_capture',language:'en',data:{role:'response',manual:false,captureScope:'chat',elements:{}}},{id:'fixture'},r=>window.captured=r)}""")
    page.locator("#turns .answer-branch p").hover(position={"x":5,"y":5})
    page.get_by_role("button",name="Select highlighted",exact=True).click()
    selected=page.evaluate("window.captured")["result"]
    assert selected["tag"]=="div" and any("div.answer-branch" in x for x in selected["selectors"]),selected
    args["elements"]["response"]=selected
    page.evaluate("appendUser('Second question');appendAnswer('<pre><code>code only answer</code></pre>')")
    assert "code only answer" in snap()["responses"][-1]["text"],snap()
    browser.close()
    print("PASS: existing deep positional mapping across turns/fresh page, full rich answer, exact model validation twice, no user/old text, same Test Element mapping, automatic full response capture")
