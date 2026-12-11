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
 const server=http.createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('<!doctype html><title>Fixture</title><textarea>unsent draft</textarea><button>Send</button>')}).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
 console.log("fixture server ready");
 const ctx=await chromium.launchPersistentContext(prof,{headless:true,channel:'chromium',args:['--no-sandbox','--disable-dev-shm-usage','--disable-extensions-except='+ext,'--load-extension='+ext]});
 try{
  console.log("chromium launched");
  const w=await wait(()=>ctx.serviceWorkers().find(w=>w.url().endsWith('/worker.js')),'extension worker');
  console.log("worker ready");
  const snapshot=()=>w.evaluate(async()=>({tabs:await chrome.tabs.query({})}));
  await w.evaluate(async origin=>{
   await initialized;
   state.clientId="fixture"; state.status="connected";ownershipReady=true;ownershipClient="fixture";
   socket={readyState:WebSocket.OPEN,send(){}};
   const home=origin+"/draft";
   idleSettings({idle_page:true,idle_targets:[{profile:"p",version:1,url:home,home_url:home,session:{home_url:home,strategy:"home"},elements:{input:{role:"input",tag:"textarea",selectors:["textarea"],phase:"any"}}}]});
  },origin);

 assert.equal(await wait(()=>w.evaluate(origin=>[...ownedTabs.values()].filter(r=>r.origin===origin&&r.role==="idle_protected").length,origin),"first draft is retained"),1);
 const first=await w.evaluate(origin=>[...ownedTabs.values()].find(r=>r.origin===origin&&r.role==="idle_protected").id,origin);
 for(let i=0;i<5;i++){await w.evaluate(()=>maintainIdle());await sleep(250)}
 assert.equal((await snapshot()).tabs.filter(t=>t.url===origin+"/draft").length,1);
 const value=await w.evaluate(async id=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>document.querySelector("textarea").value}))[0].result,first);
 assert.equal(value,"unsent draft");
 await w.evaluate(id=>chrome.tabs.remove(id),first);
 await wait(async()=>!(await snapshot()).tabs.some(t=>t.id===first),"tab removed");
 for(let i=0;i<4;i++){await w.evaluate(()=>maintainIdle());await sleep(250)}
 assert.equal((await snapshot()).tabs.filter(t=>t.url===origin+"/draft").length,0,"manual close cannot trigger a replacement during cooldown");
 const result=await w.evaluate(async origin=>{
   const other=origin.replace("127.0.0.1","localhost");
   const x=await writeIdleOpenGuard(other);
   idleClaims.set(987,{origin:other});
   await finishIdleClaim(987);
   const stillBlocked=await idleOpenGuard(other);
   idleClaims.set(988,{origin:other,committing:true});
   await finishIdleClaim(988,true);
   const nowAvailable=await idleOpenGuard(other);
   return {x,stillBlocked,nowAvailable};
 },origin);
 assert.deepEqual(result,{x:true,stillBlocked:false,nowAvailable:true});
 console.log("PASS Chromium: protected draft stays, repeat sweeps and user close never refill during cooldown, successful commit alone clears cooldown");
 } finally{await ctx.close();server.close();fs.rmSync(root,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exit(1)});
