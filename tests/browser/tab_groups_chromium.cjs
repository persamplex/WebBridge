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
 const server=http.createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('<!doctype html><title>Fixture</title><textarea></textarea><button>Send</button>')}).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
 console.log("fixture server ready");
 const ctx=await chromium.launchPersistentContext(prof,{headless:true,channel:'chromium',args:['--no-sandbox','--disable-dev-shm-usage','--disable-extensions-except='+ext,'--load-extension='+ext]});
 try{
  console.log("chromium launched");
  const w=await wait(()=>ctx.serviceWorkers().find(w=>w.url().endsWith('/worker.js')),'extension worker');
  console.log("worker ready");
  const owned=await w.evaluate(async origin=>{
   await initialized;
   state.clientId='fixture'; state.status='connected';ownershipReady=true;ownershipClient='fixture';
   const waitLoaded=async id=>{for(let i=0;i<100;i++){if((await chrome.tabs.get(id)).status==='complete')return;await new Promise(r=>setTimeout(r,25))}};
   const manual=await chrome.tabs.create({url:origin+'/manual',active:true});await waitLoaded(manual.id);
   const otherGroup=await chrome.tabs.group({tabIds:[manual.id]});
   await chrome.tabGroups.update(otherGroup,{title:'WebBridge',color:'cyan'});
   const ids={};
   for(const role of ['conversation','idle','health','studio','profile']){
     const t=await chrome.tabs.create({url:origin+'/'+role,active:false});
     await waitLoaded(t.id); await rememberOwned(t.id,origin,role);ids[role]=t.id;
   }
   return {manual:manual.id,otherGroup,ids};
  },origin);
  console.log("roles created");
  const snapshot=()=>w.evaluate(async()=>({tabs:await chrome.tabs.query({}),groups:await chrome.tabGroups.query({})}));
  const grouped=await wait(async()=>{const {tabs,groups}=await snapshot();const a=Object.values(owned.ids).map(id=>tabs.find(t=>t.id===id));const g=a[0]?.groupId;return g>=0&&g!==owned.otherGroup&&a.every(t=>t?.groupId===g)&&groups.find(x=>x.id===g)?.title==='WebBridge'&&tabs.find(t=>t.id===owned.manual)?.groupId===owned.otherGroup&&g},'owned tabs not grouped correctly');
  const current=(await snapshot()).tabs;assert.equal(current.find(t=>t.id===owned.manual).active,true);
  await w.evaluate(id=>chrome.tabs.ungroup([id]),owned.ids.studio);
  await sleep(1600);
  assert.equal((await snapshot()).tabs.find(t=>t.id===owned.ids.studio).groupId,-1);
  assert.equal((await snapshot()).tabs.find(t=>t.id===owned.ids.conversation).groupId,grouped);
  const retired=await w.evaluate(async ids=>{
   const probe=ownedTabs.get(ids.health), released=ownedTabs.get(ids.studio);
   return {probe:await disposeOwned(probe),released:await disposeOwned(released)};
  },owned.ids);
  assert.deepEqual(retired,{probe:true,released:false});
  const after=(await snapshot()).tabs;
  assert.equal(after.some(t=>t.id===owned.ids.health),false);
  assert.equal(after.some(t=>t.id===owned.ids.studio),true);
  console.log("PASS real Chromium: owned inactive probe closed; manually ungrouped tab preserved");
  console.log('PASS real Chromium: all 5 owned roles grouped, personal same-name group/focus untouched, manual ungroup respected');
 } finally{await ctx.close();server.close();fs.rmSync(root,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exit(1)});
