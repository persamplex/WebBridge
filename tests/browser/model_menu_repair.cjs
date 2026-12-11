const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {chromium}=require('/app/node_modules/playwright');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(f,desc,ms=12000){
 const start=Date.now(); let last; while(Date.now()-start<ms){try{if(last=await f())return last}catch(e){last=e.message} await sleep(100)} throw Error(desc+' '+last);
}
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wbgroup-')), ext=path.join(root,'extension'), prof=path.join(root,'profile');
 fs.cpSync('/src',ext,{recursive:true});
 const manifest=path.join(ext,'manifest.json'), m=JSON.parse(fs.readFileSync(manifest));
 m.host_permissions=[...new Set([...(m.host_permissions||[]),'http://127.0.0.1/*'])];
 fs.writeFileSync(manifest,JSON.stringify(m));
 const server=http.createServer((q,s)=>{s.setHeader('content-type','text/html');s.end("<!doctype html><meta charset=utf-8><style>body{margin:40px}textarea{width:400px;height:80px}article{padding:10px}</style>\n<div id=\"messages\"></div><textarea id=\"input\"></textarea><button type=\"button\" id=\"send\">Send</button><button id=\"private\">Private chat</button><span id=\"private-indicator\" hidden>Private active</span>\n<script>let turns=0,privateMode=false;const q=s=>document.querySelector(s);\nq('#private').onclick=()=>{privateMode=true;q('#private-indicator').hidden=false;q('#private').hidden=true};\nq('#send').onclick=()=>{if(model!=='Lite')return;let raw=q('#input').value;q('#input').value='';let text=raw.startsWith('Reply with exactly: ')?raw.slice(20):(privateMode?'private':'normal')+':'+(++turns)+':'+raw;let u=document.createElement('article');u.dataset.messageAuthorRole='user';u.textContent=raw;q('#messages').append(u);let a=document.createElement('article');a.dataset.messageAuthorRole='assistant';a.innerHTML='<p></p>';q('#messages').append(a);let i=0;const timer=setInterval(()=>{a.firstChild.textContent=text.slice(0,i+=6);if(i>=text.length)clearInterval(timer)},80);};\n\nconst mode=location.pathname.slice(1);\nconst menu=document.createElement('div');let model=mode==='already'?'Lite':'Max';let changed=false;let openings=0,closes=0;\nconst trigger=document.createElement('button');trigger.type='button';trigger.className='shared ai-model-trigger';trigger.setAttribute('aria-expanded','false');\ntrigger.textContent='Example '+model;if(mode==='dual-title')trigger.setAttribute('aria-label','Example '+model);\nconst other=document.createElement('button');other.type='button';other.className='shared';other.textContent='Unrelated';\ndocument.body.append(trigger,other,menu);\ntrigger.onclick=()=>{\n const open=trigger.getAttribute('aria-expanded')==='false';trigger.setAttribute('aria-expanded',String(open));menu.replaceChildren();\n if(!open){closes++;if(mode==='final-revert'&&closes===3)model='Max';trigger.textContent='Example '+model;if(mode==='dual-title')trigger.setAttribute('aria-label','Example '+model);if(mode==='document-reload'&&closes===3)location.reload();return}openings++;if(mode==='optimistic'&&openings===3)model='Max';trigger.textContent='Example '+model;if(mode==='dual-title')trigger.setAttribute('aria-label','Example '+model);\n for(const name of (changed&&mode==='roster'?['Lite','Third']:['Lite','Max'])){\n   const o=document.createElement('button');o.type='button';o.className='ai-model-option';o.textContent='Example '+name;{o.replaceChildren();const box=document.createElement('div'),l=document.createElement('span'),d=document.createElement('span');l.textContent=changed&&name==='Lite'&&['rename','transfer'].includes(mode)?'Different model':changed&&name==='Max'&&['collision','transfer'].includes(mode)?'Example Lite':'Example '+name;box.append(l);d.textContent=' Model description for '+name;o.append(box,d);if(changed){const badge=document.createElement('span');badge.className='status-badge';badge.textContent=' 2 remaining';o.append(badge)}}\n   if(name===model||changed&&mode==='conflict')o.classList.add('is-selected');\n   if(mode==='blocked'&&name==='Lite')o.disabled=true;\n   o.onclick=()=>{if(mode==='slow')setTimeout(()=>{model=name;trigger.textContent='Example '+model;if(mode==='dual-title')trigger.setAttribute('aria-label','Example '+model);const item=[...menu.children].find(x=>x.firstElementChild.firstElementChild.textContent==='Example '+name);if(item){for(const x of menu.children)x.classList.remove('is-selected');item.classList.add('is-selected')}},750);else if(mode==='keep'){model=name;for(const x of menu.children)x.classList.toggle('is-selected',x===o);return}else if(mode==='already'){model='Max';return}else if(mode!=='wrong')model=mode==='transfer'?'Max':name;changed=true;trigger.click()};menu.append(o);\n }\n};\nif(mode==='presend-revert')q('#input').addEventListener('input',()=>{model='Max';trigger.textContent='Example '+model});if(mode==='double'){const dup=trigger.cloneNode(true);document.body.append(dup);}\n</script>")}).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
 console.log("fixture server ready");
 const ctx=await chromium.launchPersistentContext(prof,{headless:true,channel:'chromium',args:['--no-sandbox','--disable-dev-shm-usage','--disable-extensions-except='+ext,'--load-extension='+ext]});
 try{
  console.log("chromium launched");
  const w=await wait(()=>ctx.serviceWorkers().find(w=>w.url().endsWith('/worker.js')),'extension worker');
  console.log("worker ready");

 const browserSetup=async origin=>{
   await initialized;
   state.clientId="fixture"; state.status="connected";ownershipReady=true;ownershipClient="fixture";
   socket={readyState:WebSocket.OPEN,send(){}};
 };
 await w.evaluate(browserSetup,origin);
 const loc=(role,tag,selectors,label=null)=>({tag,role,selectors,expected_text:label,phase:"any",detection:"strict"});
 const old={operation:"click",target:loc("action","button",["button.shared"])};
 const option={operation:"click",target:loc("action_option","button",["button.ai-model-option"],"Example Lite Model description for Lite")};
 const elements={input:loc("input","textarea",["#input"]),send:loc("send","button",["#send"]),response:loc("response","p",["article[data-message-author-role=assistant] p"])};
 const run=(mode,scenario="good",first=old)=>w.evaluate(async({mode,scenario,first,option,elements,origin})=>{
   const url=origin+"/"+scenario;
   const args={elements,session:{home_url:url,strategy:"home",quiet_seconds:3,strict_completion:false},activation_steps:[first,option],activation_repair:mode};
   if(mode==="verify")args.repair_expected="MODEL-A125707F";
   return await ruleHealthProbe(socket,{args,id:crypto.randomUUID(),profile:"fixture",url},origin);
 },{mode,scenario,first,option,elements,origin});
 const d=await run("discover");console.log("discovery",d);
 assert.equal(d.status,"observed");
 assert.deepEqual(d.candidate.selectors,["button.ai-model-trigger[aria-expanded]"]);
 const first={operation:"click",target:d.candidate};
 const a=await run("verify","good",first);console.log("verified",a);
 assert.equal(a.status,"ready");assert.ok(a.stream_events>0);
 const dual=await run("verify","dual-title",first);
 assert.equal(dual.send_boundary,"not_attempted");
 assert.equal(dual.reason,"recorded_model_closed_identity_unverified",JSON.stringify(dual));
 if(process.env.WB_TRIGGER_DUP){console.log("PASS Chromium: ambiguous duplicate trigger title sources blocked before Send");return}
 const badge=await run("verify","badge",first);
 if(process.env.WB_BASELINE){assert.equal(badge.reason,"recorded_model_selection_not_verified");assert.equal(badge.send_boundary,"not_attempted");console.log("BASELINE: exact option is genuinely selected, but read-back rejects changed status text");return}
 assert.equal(badge.status,"ready",JSON.stringify(badge));
 assert.equal(badge.send_boundary,"confirmed");assert.ok(badge.stream_events>0);
 for(const scenario of ["rename","collision","conflict","transfer","roster"]){
   const result=await run("verify",scenario,first);
   assert.equal(result.send_boundary,"not_attempted",JSON.stringify(result));
   assert.equal(result.reason,scenario==="conflict"?"conflicting_model_selection":"recorded_model_option_identity_unverified",JSON.stringify(result));
 }
 const optimistic=await run("verify","optimistic",first);
 assert.equal(optimistic.reason,"recorded_model_option_not_selected",JSON.stringify(optimistic));
 assert.equal(optimistic.send_boundary,"not_attempted");
 for(const scenario of ["final-revert","document-reload","presend-revert"]){
   const outcome=await run("verify",scenario,first);
   assert.equal(outcome.send_boundary,"not_attempted",JSON.stringify(outcome));
   assert.equal(outcome.reason,"recorded_model_closed_identity_unverified",JSON.stringify(outcome));
 }
 const slow=await run("verify","slow",first);
 assert.equal(slow.status,"ready");
 const stay=await run("verify","keep",first);
 assert.equal(stay.status,"ready",JSON.stringify(stay));
 const already=await run("verify","already",first);
 assert.equal(already.status,"ready",JSON.stringify(already));
 const double=await run("discover","double");
 assert.equal(double.reason,"unique_model_menu_not_found");
 const wrong=await run("verify","wrong",first);
 assert.equal(wrong.reason,"recorded_model_option_not_selected");
 assert.equal(wrong.activation_stage,"check_selection");assert.equal(wrong.send_boundary,"not_attempted");
 const blocked=await run("verify","blocked",first);
 assert.equal(blocked.reason,"recorded_model_option_not_found");
 const takeover=await w.evaluate(async ({first,option,elements,origin})=>{
   const url=origin+"/takeover",id=crypto.randomUUID();
   const foreground=(await chrome.tabs.query({active:true}))[0];
   const pending=ruleHealthProbe(socket,{id,url,profile:"fixture",args:{elements,
     session:{home_url:url,strategy:"home",quiet_seconds:3,strict_completion:false},activation_steps:[first,option],
     activation_repair:"verify",repair_expected:"MODEL-CA000002"}},origin);
   let tab;
   for(let i=0;i<100&&!tab;i++){tab=jobs.get(id)?.tab;if(!tab)await new Promise(r=>setTimeout(r,25))}
   if(!tab)throw Error("repair did not create its own tab");
   await chrome.tabs.update(tab,{active:true});
   await waitForTab(tab);
   await chrome.scripting.executeScript({target:{tabId:tab},func:()=>{document.querySelector("textarea").value="user draft"}});
   await chrome.tabs.update(foreground.id,{active:true});
   const result=await pending;
   const code=(await chrome.scripting.executeScript({target:{tabId:tab},func:()=>document.querySelector("textarea").value}))[0].result;
   return {reason:result.reason,boundary:result.send_boundary,draft:code,role:ownedTabs.get(tab)?.role};
 },{first,option,elements,origin});
 assert.deepEqual(takeover,{reason:"repair_tab_viewed",boundary:"not_attempted",draft:"user draft",role:"manual_repair"});
 console.log("PASS Chromium: exact stream, delayed selection, duplicate/disabled/manual refusal, and preservation of a draft in a viewed probe");
 } finally{await ctx.close();server.close();fs.rmSync(root,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exit(1)});
