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
 const hits={};
 const server=http.createServer((q,s)=>{if(q.method==="POST"){hits[q.url]=(hits[q.url]||0)+1;s.end("");return} s.setHeader('content-type','text/html');s.end("<!doctype html><meta charset=utf-8><style>body{margin:40px}textarea{width:400px;height:80px}article{padding:10px}</style>\n<div id=\"messages\"></div><textarea id=\"input\"></textarea><button type=\"button\" id=\"send\">Send</button><button id=\"private\">Private chat</button><span id=\"private-indicator\" hidden>Private active</span>\n<script>let turns=0,privateMode=false;const q=s=>document.querySelector(s);\nq('#private').onclick=()=>{privateMode=true;q('#private-indicator').hidden=false;q('#private').hidden=true};\nq('#send').onclick=()=>{if(model!=='Lite'||trigger.getAttribute('aria-expanded')==='true')return;navigator.sendBeacon('/submit-'+mode);if(mode==='uncertain')return;let raw=q('#input').value;q('#input').value='';let text=raw.match(/Reply with exactly: ([A-Z0-9-]+)/)?.[1]||'' ? raw.match(/Reply with exactly: ([A-Z0-9-]+)/)[1]:(privateMode?'private':'normal')+':'+(++turns)+':'+raw;let u=document.createElement('article');u.dataset.messageAuthorRole='user';u.textContent=raw;q('#messages').append(u);let a=document.createElement('article');a.dataset.messageAuthorRole='assistant';a.innerHTML='<p></p>';q('#messages').append(a);let i=0;const timer=setInterval(()=>{a.firstChild.textContent=text.slice(0,i+=6);if(i>=text.length)clearInterval(timer)},80);};\n\nconst mode=location.pathname.slice(1);\nconst menu=document.createElement('div');let model=['backup','uncertain'].includes(mode)?'Lite':'Max';\nconst trigger=document.createElement('button');trigger.type='button';trigger.className='shared ai-model-trigger';trigger.setAttribute('aria-expanded','false');\ntrigger.textContent='Example '+model;\nconst other=document.createElement('button');other.type='button';other.className='shared';other.textContent='Unrelated';\ndocument.body.append(trigger,other,menu);\ntrigger.onclick=()=>{\n const open=trigger.getAttribute('aria-expanded')==='false';trigger.setAttribute('aria-expanded',String(open));menu.replaceChildren();\n trigger.textContent='Example '+model;if(!open)return;\n for(const name of ['Lite','Max']){\n   const o=document.createElement('button');o.type='button';o.className='ai-model-option';const label=document.createElement('span'),heading=document.createElement('div'),desc=document.createElement('span');label.textContent='Example '+name;heading.append(label);desc.textContent=' Model description for '+name;o.append(heading,desc);\n   if(name===model)o.classList.add('is-selected');if(mode==='good'&&model==='Lite'){const badge=document.createElement('span');badge.className='status-badge';badge.textContent=' 2 remaining';o.append(badge);}\n   if(mode==='blocked'&&name==='Lite')o.disabled=true;\n   o.onclick=()=>{if(mode==='slow')setTimeout(()=>{model=name;const item=[...menu.children].find(x=>x.textContent==='Example '+name);if(item){for(const x of menu.children)x.classList.remove('is-selected');item.classList.add('is-selected')}},750);else if(mode==='good'){model=name;for(const x of menu.children)x.classList.toggle('is-selected',x===o);const badge=document.createElement('span');badge.className='status-badge';badge.textContent=' 2 remaining';o.append(badge);return}else if(mode!=='wrong')model=name;trigger.click()};menu.append(o);\n }\n};\nif(mode==='double'){const dup=trigger.cloneNode(true);document.body.append(dup);}\n</script>")}).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
 console.log("fixture server ready");
 const ctx=await chromium.launchPersistentContext(prof,{headless:true,channel:'chromium',args:['--no-sandbox','--disable-dev-shm-usage','--disable-extensions-except='+ext,'--load-extension='+ext]});
 try{
  console.log("chromium launched");
  const w=await wait(()=>ctx.serviceWorkers().find(w=>w.url().endsWith('/worker.js')),'extension worker');
  console.log("worker ready");


 const {DatabaseSync}=require("node:sqlite");
 const base="http://127.0.0.1:19812";
 const auth={Authorization:"Bearer fixture-normal-route-01234567890123456789","Content-Type":"application/json"};
 async function api(endpoint,body,verb){
   const r=await fetch(base+endpoint,{headers:auth,method:verb||(body?"POST":"GET"),body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(170000)});
   return {status:r.status,body:await r.json()};
 }
 await wait(async()=> (await api("/health")).status===200,"isolated backend");
 const client=(await api("/api/clients",{name:"Chromium normal path fixture"})).body;
 assert.ok(client.id&&client.key);
 const loc=(role,tag,selectors,label=null)=>({tag,role,selectors,expected_text:label,phase:"any",detection:"strict"});
 const old={operation:"click",target:loc("action","button",["button.shared"])};
 const option={operation:"click",target:loc("action_option","button",["button.ai-model-option"],"Example Lite Model description for Lite")};
 const elements={input:loc("input","textarea",["#input"]),send:loc("send","button",["#send"]),response:loc("response","p",["article[data-message-author-role=assistant] p"])};
 const db=new DatabaseSync("/state/webbridge.db");
 function seed(name,steps,url){
  const configuration={name,client_id:client.id,url,profile:crypto.randomUUID(),version:1,status:"draft",elements,validation:[],
    workflows:{},variants:{lite:{status:"ready",revision:0,validated_revision:0,validated_version:1,
      activation_mode:"recorded",steps,session:{strategy:"home",home_url:url,quiet_seconds:3,strict_completion:false}}}};
  db.prepare("INSERT OR REPLACE INTO web_models(name,config) VALUES(?,?)").run(name,JSON.stringify(configuration));
 }
 seed("first",[old,option],origin+"/good");
 seed("second",[],origin+"/backup");
 await w.evaluate(async ({base,key})=>{await initialized;await chrome.storage.local.set({address:base,key,enabled:true});connect()},{base,key:client.key});
 await wait(async()=>((await api("/api/clients")).body||[]).some(c=>c.id===client.id&&c.extension_version==="0.7.82"),"real WebSocket handshake");
 const route=(await api("/api/smart-engine")).body;
 route.routing=true;route.failover=false;route.groups=[{id:"medium",preparation_failover:true,members:[{model:"first/lite",priority:0},{model:"second/lite",priority:1}]}];
 const saved=await api("/api/smart-engine",route,"PUT");assert.equal(saved.status,200,JSON.stringify(saved));
 const chat=(model,nonce)=>api("/api/playground/chat",{model,webbridge:{new_chat:true,repair_attempts:0,activity_summaries:false},messages:[{role:"user",content:"Reply with exactly: "+nonce}]});
 if(process.env.ONLY_UNCERTAIN!=="1"){
 const r=await chat("medium","FALLBACK-TEST");
 assert.equal(r.status,200,JSON.stringify(r));
 assert.equal(r.body.choices[0].message.content,"FALLBACK-TEST");
 await wait(()=>hits["/submit-backup"]===1,"backup submission once");
 assert.equal(hits["/submit-good"]||0,0,"original Send never clicked");
 console.log("PASS real API and Chromium: Medium switched after proven pre-send activation failure; original sent 0, backup sent exactly 1");
 // This fixture seeds only the typed deterministic pathway, not an external planner.
 assert.equal((await api("/api/auto-repair")).body.config.enabled,true);
 for(const n of ["AMBIG-TEST-1","AMBIG-TEST-2","AMBIG-TEST-3"]){
   const x=await chat("first/lite",n);assert.equal(x.status,409,JSON.stringify(x));
   assert.match(JSON.stringify(x.body),/Ambiguous locator/i);
 }
 const repaired=await wait(async()=>{
    const r=(await api("/api/auto-repair")).body.incidents.find(x=>x.target==="first/lite");
    if(r?.status==="Rolled Back"||r?.status==="Human Action Needed")throw Error(JSON.stringify({reason:r.reason,tests:r.tests}));
    return r?.status==="Recovered"&&r;
 },"independent AutoRepair recovery through real API/WS",110000);
 assert.equal(repaired.change.kind,"activation_locator");
 const live=JSON.parse(db.prepare("select config from web_models where name=?").get("first").config);
 assert.equal(live.variants.lite.validation.at(-1).source,"isolated_activation_selection");

 const exact=await chat("first/lite","NORMAL-AFTER-REPAIR");
 assert.equal(exact.status,200,JSON.stringify(exact));
 assert.equal(exact.body.choices[0].message.content,"NORMAL-AFTER-REPAIR");
 await wait(()=>hits["/submit-good"]===4,"three isolated confirmations and normal production-path send");
 assert.equal(hits["/submit-backup"],1);
 console.log("PASS real API and Chromium: repaired on independent candidate probes, verified after apply, then normal route used repaired control");
 }
 const previousBackup=hits['/submit-backup']||0;
 // A real click is observed by the provider fixture, but no acceptance or reply
 // is exposed to the DOM. Losing the isolated tab must never cause a second Send.
 seed("third",[],origin+"/uncertain");
 const plan=(await api("/api/smart-engine")).body;
 plan.groups=[{id:"medium",preparation_failover:true,members:[{model:"third/lite",priority:0},{model:"second/lite",priority:1}]}];
 assert.equal((await api("/api/smart-engine",plan,"PUT")).status,200);
 const pending=chat("medium","UNCERTAIN-DO-NOT-REPLAY");
 await wait(()=>hits["/submit-uncertain"]===1,"real third provider saw Send",30000);
 const tabCount=await w.evaluate(async origin=>{
   const tabs=(await chrome.tabs.query({})).filter(t=>t.url===origin+"/uncertain");
   if(tabs.length===1)await chrome.tabs.update(tabs[0].id,{url:"about:blank"});
   return tabs.length;
 },origin);
 assert.equal(tabCount,1);
 const outcome=await pending;
 assert.ok(outcome.status>=400,JSON.stringify(outcome));
 const journal=db.prepare("select state,record from execution_runs where json_extract(record,'$.destination')=? order by updated desc limit 1").get("third/lite");
 assert.ok(journal && JSON.parse(journal.record).possibly_sent,JSON.stringify(journal));
 assert.equal(hits["/submit-uncertain"],1);
 assert.equal(hits["/submit-backup"]||0,previousBackup,"no second submit on backup");
 console.log("PASS real API and Chromium: click without acceptance + navigation held as possibly sent; no replay or switch to backup");

 } finally{await ctx.close();server.close();fs.rmSync(root,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exit(1)});
