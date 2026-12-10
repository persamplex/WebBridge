importScripts("accounts.js");
let socket, timer, reconnectTimer, attempt = 0, generation = 0;
const jobs = new Map();
const reasoningApplied=new Map();
// Presentation only: ownership is granted exclusively for extension-created tabs.
const managedTabKey=id=>"wb_managed_group_"+id;
let managedGroupChain=Promise.resolve();
async function reconcileManagedGroups(newTab=null,origin=null){
 const all=await chrome.storage.session.get(null),durable=await chrome.storage.local.get(null);
 const records=Object.entries({...durable,...all}).filter(([k])=>k.startsWith("wb_managed_group_"));
 const byWindow=new Map();
 for(const [key,record] of records){
   try{
     const id=Number(key.slice("wb_managed_group_".length)),tab=await chrome.tabs.get(id);
     if(tab.pinned||tab.groupId!==record.group||new URL(tab.url).origin!==record.origin)continue;
     if(!byWindow.has(tab.windowId))byWindow.set(tab.windowId,[]);
     byWindow.get(tab.windowId).push({tab,origin:record.origin});
   }catch{}
 }
 if(newTab&&!newTab.pinned&&newTab.groupId===-1){
   if(!byWindow.has(newTab.windowId))byWindow.set(newTab.windowId,[]);
   byWindow.get(newTab.windowId).push({tab:newTab,origin});
 }
 for(const [windowId,entries] of byWindow){
   let group=null;
   const ids=new Set(entries.map(e=>e.tab.id));
   for(const {tab} of entries){
     if(tab.groupId===-1)continue;
     const members=await chrome.tabs.query({groupId:tab.groupId});
     if(members.length&&members.every(t=>ids.has(t.id))){group=tab.groupId;break}
   }
   const movable=[];
   for(const entry of entries){
     const tab=await chrome.tabs.get(entry.tab.id).catch(()=>null);
     if(!tab||tab.pinned||tab.windowId!==windowId||tab.groupId!==entry.tab.groupId)continue;
     if(tab.groupId!==-1){
       const members=await chrome.tabs.query({groupId:tab.groupId});
       if(!members.every(t=>ids.has(t.id)))continue;
     }
     movable.push(entry);
   }
   if(!movable.length)continue;
   if(group===null){const existing=await chrome.tabGroups.query({windowId,title:"WebBridge",color:"cyan"});if(existing.length)group=existing.sort((a,b)=>a.id-b.id)[0].id}
   const move=movable.filter(e=>e.tab.groupId!==group);
   if(group===null)group=await chrome.tabs.group({tabIds:movable.map(e=>e.tab.id),createProperties:{windowId}});
   else if(move.length)await chrome.tabs.group({groupId:group,tabIds:move.map(e=>e.tab.id)});
   const saved={};
   for(const e of movable)saved[managedTabKey(e.tab.id)]={group,origin:e.origin};
   await chrome.storage.local.set(saved);await chrome.storage.session.set(saved);
   await chrome.tabGroups.update(group,{title:"WebBridge",color:"cyan"});
 }
}
function queueManagedGroups(tab=null,origin=null){
 managedGroupChain=managedGroupChain.catch(()=>{}).then(()=>reconcileManagedGroups(tab,origin)).catch(e=>console.debug("WebBridge tab group:",e.message));
 return managedGroupChain;
}
async function markManagedTab(tab,origin){await queueManagedGroups(tab,origin)}
chrome.runtime.onStartup.addListener(()=>void queueManagedGroups());
chrome.runtime.onInstalled.addListener(()=>void queueManagedGroups());
void queueManagedGroups();
async function managedActivity(job,active){
 try{
   if(!job?.tab)return;
   const owned=(await chrome.storage.session.get(managedTabKey(job.tab)))[managedTabKey(job.tab)];
   if(!owned||owned.origin!==job.origin)return;
   const tab=await chrome.tabs.get(job.tab);
   if(tab.groupId!==owned.group||new URL(tab.url).origin!==owned.origin)return;
   await chrome.scripting.executeScript({target:{tabId:job.tab},func:(on,origin)=>{
     if(location.origin!==origin)return;
     const id="__wb_activity_indicator";
     const key="__wbActivityIndicatorTimer";
     clearTimeout(globalThis[key]);
     document.getElementById(id)?.remove();
     if(!on)return;
     const host=document.createElement("div");host.id=id;host.dataset.webbridgeUi="activity";
     host.style.cssText="all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647;pointer-events:none";
     const root=host.attachShadow({mode:"closed"}),badge=document.createElement("div");
     badge.style.cssText="display:flex;align-items:center;gap:8px;background:#102637;color:#a8f3e1;border:1px solid #65e4c6;border-radius:20px;padding:8px 13px;font:600 12px system-ui;box-shadow:0 4px 18px #0005";
     const arrow=document.createElement("span");arrow.textContent="➤";arrow.style.color="#65e4c6";
     const label=document.createElement("span");label.textContent="WebBridge · Working";
     badge.append(arrow,label);root.append(badge);document.documentElement.append(host);
     globalThis[key]=setTimeout(()=>host.remove(),180000);
   },args:[active,job.origin]});
 }catch(e){console.debug("WebBridge activity:",e.message)}
}

let ttlSeconds=0,ttlSweeping=false;
const ttlClosing=new Set();
const ttlKey=k=>"ttl_meta_"+k;
const expiredKey=k=>"expired_"+k;
// A spare is owned by the extension until an atomic conversation allocation.
const idleTabs=new Map(),idleClaims=new Map(),idleRetry=new Map(),openingKeys=new Set(),openingOrigins=new Map(),idleCreating=new Map();
const idleStorageKey="wb_idle_owned_v2";
let idleEnabled=false,idleTargets=[],idleSweep=false,idleAgain=false,idleEpoch=0,idleTimer=null,idleRestored=false;
let idleStorageChain=Promise.resolve(),idlePreferred=null;
const IDLE_CAP_PER_SITE=1; // One spare per eligible origin, not per model.
// Healthy idle tabs have no age limit. Conversation TTL starts at binding.
const idleLastReports=new Map(),idleLastProbeAt=new Map();
function idleReport(stage,reason="",profile=null){
 const message={type:"idle_status",stage,reason,profile,spares:idleTabs.size,claims:idleClaims.size};
 const fingerprint=JSON.stringify(message);
 const key=profile||"global";
 if(fingerprint===idleLastReports.get(key))return;
 if(stage==="preparing"){if(Date.now()-(idleLastProbeAt.get(key)||0)<2000)return;idleLastProbeAt.set(key,Date.now())}
 if(socket?.readyState===WebSocket.OPEN&&state.status==="connected"){socket.send(fingerprint);idleLastReports.set(key,fingerprint)}
}
function idleOrigin(value){try{return new URL(value).origin}catch{return ""}}
function idleHome(value){try{const u=new URL(value);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password?u.href:""}catch{return ""}}
function idleTargetKey(t){return JSON.stringify([t.profile||"",t.version||0,idleHome(t.home_url)])}
function idleTargetMap(){const map=new Map();for(const t of idleEnabled?idleTargets:[]){
 const origin=idleOrigin(t.url),home=idleHome(t.home_url);
 if(origin&&home&&idleOrigin(home)===origin&&!map.has(origin))map.set(origin,{...t,home_url:home});
 }if(idlePreferred){const [origin,profile]=idlePreferred;const match=idleTargets.find(t=>idleOrigin(t.url)===origin&&t.profile===profile&&idleHome(t.home_url)&&idleOrigin(t.home_url)===origin);if(match){map.delete(origin);return new Map([[origin,{...match,home_url:idleHome(match.home_url)}],...map])}}return map}
function persistIdle(){
 const records=[...idleTabs.values()].map(({id,home,resolvedHome,client,origin,targetKey,created,ready})=>({id,home,resolvedHome,client,origin,targetKey,created,ready:!!ready}));
 idleStorageChain=idleStorageChain.catch(()=>{}).then(async()=>{await chrome.storage.local.set({[idleStorageKey]:records});await chrome.storage.session.set({[idleStorageKey]:records})});
 return idleStorageChain;
}
function idleProtected(id){return studioTabs.has(id)||[...jobs.values()].some(j=>j.tab===id)}
async function safeDisposeIdle(entry){
 try{
  const tab=await chrome.tabs.get(entry.id),all=await chrome.storage.session.get(null);
  if(tab.active||tab.audible||tab.pinned||tab.incognito||idleProtected(entry.id)||all["studio_"+entry.id]||
    Object.entries(all).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===entry.id))return false;
  // Only close a still-owned page on its original URL, never a user's redirected tab.
  if(idleHome(tab.url)!==(entry.resolvedHome||entry.home)&&tab.url!=="about:blank"&&tab.url!==""&&(entry.ready||idleOrigin(tab.url)!==entry.origin))return false;
  const fresh=await chrome.tabs.get(entry.id);
  if(fresh.active||fresh.audible||fresh.pinned||idleProtected(entry.id)||fresh.url!==tab.url)return false;
  await chrome.tabs.remove(entry.id);return true;
 }catch{return false}
}
let idleRestorePromise=null;
async function restoreIdleOwnership(){
 if(idleRestored)return;
 if(idleRestorePromise)return idleRestorePromise;
 idleRestorePromise=(async()=>{
  if(!idleEnabled||state.status!=="connected")return;
  const all=await chrome.storage.session.get(null), durable=await chrome.storage.local.get([idleStorageKey,"wb_idle_preferred"]);
  if(!idlePreferred&&Array.isArray(durable.wb_idle_preferred))idlePreferred=durable.wb_idle_preferred;
  const stored=durable[idleStorageKey]??all[idleStorageKey]??[];
  const restoreSocket=socket,restoreEpoch=idleEpoch;
  for(const entry of stored.slice(0,32)){
   if(!Number.isInteger(entry.id)||entry.client!==state.clientId||idleHome(entry.home)!==entry.home||idleClaims.has(entry.id))continue;
   if(Object.entries(all).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===entry.id)||all["studio_"+entry.id])continue;
   const target=idleTargets.find(t=>idleTargetKey(t)===entry.targetKey&&idleOrigin(t.url)===entry.origin);
   const tab=await chrome.tabs.get(entry.id).catch(()=>null);
   if(!target||!tab||!idleEligible(entry,tab)||tab.discarded||idleTabs.has(entry.origin))continue;
   // Revalidate after an extension restart, not during the normal claim path.
   try{
    if(!(await agentCall({tab:tab.id,ws:socket,cancelled:false,origin:entry.origin},"idle_ready",{...target,session:{...target.session,home_url:entry.resolvedHome||entry.home}})).ready)continue;
    if(socket!==restoreSocket||idleEpoch!==restoreEpoch||!idleEnabled||idleProtected(entry.id))return;
    idleTabs.set(entry.origin,{...entry,ready:true,created:Date.now()});idlePreferred=[entry.origin,target.profile];idleReport("ready","restored",target.profile);
   }catch{}
  }
  idleRestored=true;await persistIdle();
 })();
 try{await idleRestorePromise}finally{idleRestorePromise=null}
}
function scheduleIdle(delay=0){
 if(idleTimer!==null){if(delay!==0)return;clearTimeout(idleTimer);idleTimer=null}
 idleTimer=setTimeout(()=>{idleTimer=null;void maintainIdle().catch(()=>idleReport("failed","maintenance_error"))},delay);
}
let smartTabLimit=0,managedCreationChain=Promise.resolve();
async function createManagedTab(url){
 if(!smartTabLimit)return chrome.tabs.create({url,active:false});
 const task=managedCreationChain.catch(()=>{}).then(async()=>{
   if(smartTabLimit&&(await chrome.tabs.query({})).length>=smartTabLimit)throw Error("Smart browser tab limit reached; request not submitted");
   return chrome.tabs.create({url,active:false});
 });
 managedCreationChain=task.catch(()=>{});
 return task;
}
function idleSettings(message){
 if(Number.isInteger(message.smart_tab_limit)&&message.smart_tab_limit>=0&&message.smart_tab_limit<=200)smartTabLimit=message.smart_tab_limit;
 if(typeof message.idle_page!=="boolean")return;
 const targets=Array.isArray(message.idle_targets)?message.idle_targets:[];
 if(idleEnabled!==message.idle_page||JSON.stringify(idleTargets)!==JSON.stringify(targets)){idleEpoch++;idleRetry.clear();idleEnabled=message.idle_page;idleTargets=targets}
 scheduleIdle();
}
function idleBusy(origin){return accountLocks.has(origin)||[...jobs.values()].some(j=>j.recovering&&j.origin===origin)}
async function discardIdle(origin,entry){
 if(idleTabs.get(origin)!==entry)return;
 idleTabs.delete(origin);
 await safeDisposeIdle(entry);await persistIdle();
}
async function invalidateIdle(origin){
 idleEpoch++;
 const pending=idleCreating.get(origin);if(pending)await pending.catch(()=>{});
 const entry=idleTabs.get(origin);if(entry)await discardIdle(origin,entry);
 // Claims are reserved until allocation settles; account/recovery paths refuse concurrent opens.
}
function releaseIdleUser(id){
 let changed=false;
 for(const [origin,entry] of idleTabs)if(entry.id===id){idleTabs.delete(origin);changed=true}
 if(idleClaims.delete(id))changed=true;
 if(changed){void persistIdle().catch(()=>{});scheduleIdle(1000)}
}
function idleEligible(entry,tab){
 return tab&&!tab.audible&&!tab.pinned&&!tab.incognito&&tab.status==="complete"&&idleHome(tab.url)===(entry.resolvedHome||entry.home)&&!idleProtected(entry.id);
}
async function maintainIdle(){
 if(idleSweep){idleAgain=true;return}
 idleSweep=true;
 try{
  await restoreIdleOwnership();
  const ws=socket,client=state.clientId,epoch=idleEpoch;
  const connected=state.status==="connected"&&ws?.readyState===WebSocket.OPEN;
  if(!connected)return;
  const candidates=idleTargetMap();
  const targets=candidates;
  if(!idleEnabled)idleReport("disabled");else if(!targets.size)idleReport("waiting","no_eligible_target");
  for(const [origin,entry] of idleTabs){
   if(idleCreating.has(origin))continue;
   const target=targets.get(origin);
   let valid=!!target&&entry.client===client&&entry.targetKey===idleTargetKey(target)&&!idleBusy(origin);
   if(valid){try{const tab=await chrome.tabs.get(entry.id);valid=tab.status==="loading"&&idleHome(tab.pendingUrl||tab.url)===(entry.resolvedHome||entry.home)&&!tab.pinned&&!tab.audible&&!tab.incognito&&!idleProtected(entry.id)||idleEligible(entry,tab)&&!tab.discarded;valid=valid&&await chrome.permissions.contains({origins:[origin+"/*"]})}catch{valid=false}}
   if(!valid)await discardIdle(origin,entry);
  }
  for(const origin of idleRetry.keys())if(!candidates.has(origin)||idleRetry.get(origin)<=Date.now())idleRetry.delete(origin);
  for(const [origin,target] of targets){
   if(!idleEnabled||socket!==ws||state.clientId!==client||idleEpoch!==epoch)break;
   if(idleTabs.has(origin)||idleCreating.has(origin)||[...idleClaims.values()].some(e=>e.origin===origin)||idleRetry.has(origin)||idleBusy(origin)||openingOrigins.has(origin))continue;
   const task=(async()=>{
   if(!idleEnabled||socket!==ws||state.clientId!==client||idleEpoch!==epoch)return;
   if(idleTabs.has(origin)||[...idleClaims.values()].some(e=>e.origin===origin)||idleRetry.has(origin)||idleBusy(origin)||openingOrigins.has(origin))return;
   if(!await chrome.permissions.contains({origins:[origin+"/*"]})||!idleEnabled||socket!==ws||idleEpoch!==epoch||idleBusy(origin)||openingOrigins.has(origin))return;
   let entry;
   try{
    if(smartTabLimit&&(await chrome.tabs.query({})).length>=smartTabLimit){idleRetry.set(origin,Date.now()+15000);scheduleIdle(15000);return;}
    idleReport("creating","",target.profile);
    const creation=(async()=>{
      const tab=await createManagedTab(target.home_url);
      entry={id:tab.id,home:target.home_url,client,origin,targetKey:idleTargetKey(target),created:Date.now(),ready:false};
      idleTabs.set(origin,entry);await persistIdle();
      idleReport("loading","",target.profile);
      await markManagedTab(tab,origin);
      return tab;
    })();
    const tab=await creation;
    if(idleEpoch!==epoch||idleBusy(origin)||socket!==ws){await discardIdle(origin,entry);return}
    const job={tab:tab.id,ws,cancelled:false,origin};
    const until=Date.now()+45000;
    let lastReason="loading";
    while(Date.now()<until&&idleEnabled&&idleTabs.get(origin)===entry&&socket===ws&&idleEpoch===epoch&&!idleBusy(origin)){
     try{
      const current=await chrome.tabs.get(tab.id);
      if(current.status==="complete"&&!current.pinned&&!current.audible&&!current.incognito&&!current.discarded&&!idleProtected(entry.id)&&idleOrigin(current.url)===origin){
       const resolved=idleHome(current.url);
       const probe=await agentCall(job,"idle_ready",{...target,session:{...target.session,home_url:resolved}});
       if(probe.ready){entry.resolvedHome=resolved;entry.ready=true;await persistIdle();idleReport("ready","",target.profile);break}
       lastReason=probe.reason||"composer_not_ready";
      }else lastReason=current.status!=="complete"?"loading":idleHome(current.url)!==entry.home?"home_url_mismatch":"tab_ineligible";
     }catch{lastReason="agent_unavailable"}
     idleReport("preparing",lastReason,target.profile);
     await pause(250);
    }
    if(!entry.ready||!idleEnabled||socket!==ws||idleEpoch!==epoch||idleBusy(origin)){if(socket===ws&&idleEnabled){idleReport("failed",lastReason,target.profile);idleRetry.set(origin,Date.now()+60000);await discardIdle(origin,entry);scheduleIdle(60000)}}
   }catch{idleReport("failed","create_or_storage_error",target.profile);idleRetry.set(origin,Date.now()+60000);if(entry)await discardIdle(origin,entry)}
   })();
   idleCreating.set(origin,task);
   void task.catch(()=>{}).finally(()=>{if(idleCreating.get(origin)===task)idleCreating.delete(origin);scheduleIdle()});
  }
 }finally{idleSweep=false;if(idleAgain){idleAgain=false;scheduleIdle(250)}}
}
async function takeIdle(origin,home,args,ws,profile){
 await restoreIdleOwnership();
 if(!idleEnabled||idleBusy(origin)||!await chrome.permissions.contains({origins:[origin+"/*"]}))return null;
 const target=idleTargets.find(t=>t.profile===profile&&idleOrigin(t.url)===origin&&idleHome(t.home_url)===home);
 const pending=idleCreating.get(origin);if(pending)await Promise.race([pending.catch(()=>{}),pause(45000)]);
 let entry=idleTabs.get(origin);
 const until=Date.now()+5000;
 while(entry&&!entry.ready&&target&&entry.targetKey===idleTargetKey(target)&&entry.client===state.clientId&&socket===ws&&idleEnabled&&!idleBusy(origin)&&Date.now()<until){
   await pause(150);entry=idleTabs.get(origin);
 }

 if(!entry?.ready||!target||entry.client!==state.clientId||entry.home!==home||target.profile!==profile||entry.targetKey!==idleTargetKey(target)){idleReport("miss",!entry?"no_spare":!entry.ready?"preparing":!target?"ineligible_target":"identity_or_age",profile);return null}
 idleTabs.delete(origin);idleClaims.set(entry.id,entry);
 const epoch=idleEpoch;let success=false;
 try{
  await persistIdle();
  const tab=await chrome.tabs.get(entry.id);
  if(!idleEligible(entry,tab)||tab.discarded||idleBusy(origin))return null;
  // Readiness was established when the spare was prepared. Claim is metadata-only:
  // no reload, navigation, script injection or repeated DOM readiness probe.
  const fresh=await chrome.tabs.get(tab.id);
  if(idleClaims.get(tab.id)===entry&&idleEnabled&&socket===ws&&idleEpoch===epoch&&idleEligible(entry,fresh)&&!fresh.discarded&&!idleBusy(origin)){success=true;return fresh}
 }catch{}finally{
  if(!success&&idleClaims.get(entry.id)===entry){idleClaims.delete(entry.id);await safeDisposeIdle(entry);await persistIdle()}
 }
 return null;
}
async function finishIdleClaim(id){if(idleClaims.delete(id))await persistIdle();scheduleIdle()}
function finishOpening(key,origin){
 if(!key||!openingKeys.delete(key))return;
 const n=(openingOrigins.get(origin)||1)-1;
 if(n)openingOrigins.set(origin,n);else openingOrigins.delete(origin);
 scheduleIdle();
}
function isIdleOwned(id,stored=[]){
 return idleClaims.has(id)||[...idleTabs.values(),...stored].some(e=>e.id===id);
}
function applyTTL(value){ttlSeconds=Number.isInteger(value)&&value>=0&&value<=86400?value:0}
async function touchConversation(key,tab,origin,lease=0){
 if(!key.startsWith("conversation_")||isIdleOwned(tab))return;
 await chrome.storage.session.set({[ttlKey(key)]:{tab,origin,clientId:state.clientId,last:Date.now(),lease:Date.now()+lease}});
}
async function expireConversations(){
 if(ttlSweeping||state.status!=="connected"||!state.clientId)return;
 ttlSweeping=true;
 try{
   const all=await chrome.storage.session.get(null),now=Date.now();
   const durable=await chrome.storage.local.get(idleStorageKey);
   const stored=durable[idleStorageKey]||[];
   const tombstones=Object.entries(all).filter(([k,v])=>k.startsWith("expired_conversation_")).sort((a,b)=>b[1]-a[1]);
   const old=tombstones.filter((x,i)=>i>=500||now-x[1]>86400000).map(x=>x[0]);
   if(old.length)await chrome.storage.session.remove(old);
   if(!ttlSeconds)return;
   for(const [metaKey,meta] of Object.entries(all)){
     if(!metaKey.startsWith("ttl_meta_conversation_")||meta?.clientId!==state.clientId||now-meta.last<ttlSeconds*1000||now<meta.lease)continue;
     const key=metaKey.slice("ttl_meta_".length),id=meta.tab;
     if(isIdleOwned(id,stored)||all[key]!==id||openingKeys.has(key)||studioTabs.has(id)||accountLocks.has(meta.origin)||[...jobs.values()].some(j=>j.tab===id))continue;
     ttlClosing.add(id);
     try{
       const tab=await chrome.tabs.get(id),fresh=await chrome.storage.session.get([key,metaKey,"studio_"+id]);
       if(isIdleOwned(id,stored)||tab.active||tab.audible||tab.pinned||tab.status==="loading"||fresh["studio_"+id]||new URL(tab.url).origin!==meta.origin||fresh[key]!==id||Date.now()-fresh[metaKey]?.last<ttlSeconds*1000||Date.now()<fresh[metaKey]?.lease||openingKeys.has(key)||[...jobs.values()].some(j=>j.tab===id)||!ttlSeconds)continue;
       await chrome.storage.session.set({[expiredKey(key)]:Date.now()});
       try{await chrome.tabs.remove(id)}catch(e){await chrome.storage.session.remove(expiredKey(key));throw e}
       await chrome.storage.session.remove([key,metaKey]);
       if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:"tab_expired"}));
     }catch{}finally{ttlClosing.delete(id)}
   }
 }finally{ttlSweeping=false}
}
setInterval(()=>{if(ttlSeconds)void expireConversations().catch(()=>{})},1000);
const studioPending=new Map();
const studioTabs=new Set();
const studioOrigins=new Map();
const restoring=new Set();
const pendingLaunches=new Map();
const launchRunning=new Set();
let draining=false,drainAgain=false;
const frameReady=new Set();
let pingTimer,pingFlight;
let state = {status: "offline", clientName: "", tabCount: 0, pingMs:null,clientId:null};
const storage = chrome.storage.local;
const initialized = storage.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
function report(status, extra = {}) {
  state = {...state, status, ...extra};
  chrome.runtime.sendMessage({type: "state", state}).catch(() => {});
}
function stop() {
  idleEpoch++;idleEnabled=false;idleTargets=[];scheduleIdle();
  generation++;
  clearInterval(timer);clearInterval(pingTimer);pingFlight=null; clearTimeout(reconnectTimer); reconnectTimer = undefined;
  for(const p of studioPending.values()){clearTimeout(p.timer);p.reject(Error("Connection changed"))}studioPending.clear();
  if (socket) { const old = socket; socket = undefined; old.close(); }
}
function endpoint(address) {
  const u = new URL(address);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash) throw Error("Invalid server address");
  if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol === "http:" && local) u.protocol = "ws:";
  if (u.protocol !== "wss:" && !(local && u.protocol === "ws:")) throw Error("Use WSS for public connections");
  u.pathname = u.pathname.replace(/\/$/, "") + "/ws/browser";
  return u.href;
}
async function connect() {
  await initialized;
  stop();
  const current = generation;
  const {address, key, enabled} = await storage.get(["address", "key", "enabled"]);
  if (current !== generation || !enabled || !address || !key) return;
  let ws;
  try { ws = new WebSocket(endpoint(address)); }
  catch (error) { report("error", {error: error.message}); return; }
  socket = ws;
  report("connecting", {error: "", clientName: "", tabCount: 0});
  ws.onopen = () => {
    if (socket !== ws) return;
    ws.send(JSON.stringify({type:"auth", key, extension_version:chrome.runtime.getManifest().version, browser_version:navigator.userAgent}));
  };
  ws.onmessage = async (event) => {
    if (socket !== ws) return;
    let message;
    try { message = JSON.parse(event.data); } catch { ws.close(1000); return; }
    if(message.type==="pong"&&pingFlight?.nonce===message.nonce){
      report(state.status,{pingMs:Math.round(performance.now()-pingFlight.start)});pingFlight=null;return;
    }
    if(message.type==="studio_result"){
      const p=studioPending.get(message.id);if(p){studioPending.delete(message.id);clearTimeout(p.timer);message.error?p.reject(Error(message.error)):p.resolve(message.result)}return;
    }
    if(message.type==="idle_settings"){idleSettings(message);return;}
    if(message.type==="client_settings"||message.type==="heartbeat_ack"){if(typeof message.extension_version==="string")state.latestVersion=message.extension_version;applyTTL(message.tab_ttl_seconds);idleSettings(message);void expireConversations().catch(()=>{});return;}
    if (message.type === "rpc") { void rpc(ws,message); return; }
    if (message.type === "rpc_cancel") { const job=jobs.get(message.id); if(job){
      job.cancelled=true;
      if(job.tab)chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{});
      if(message.stop_generation&&job.submitted&&job.chatArgs)job.stopTask=(async()=>{
        try{const tab=await chrome.tabs.get(job.tab);if(new URL(tab.url).origin===job.origin)await chrome.tabs.sendMessage(job.tab,{type:"agent_stop_generation",args:job.chatArgs},{frameId:0})}catch{}
      })();
    } return; }
    if (message.type === "auth_ok") {
      applyTTL(message.tab_ttl_seconds);
      for(const tab of await chrome.tabs.query({active:true}))previouslyActive.set(tab.windowId,tab.id);
      attempt = 0;
      idleLastReports.clear();idleLastProbeAt.clear();report("connected", {clientName: message.client_name,clientId:message.client_id,pingMs:null,latestVersion:message.extension_version||null});idleSettings(message);
      const ping=()=>{if(socket!==ws||ws.readyState!==WebSocket.OPEN)return;if(pingFlight){if(performance.now()-pingFlight.start<30000)return;report("connecting",{pingMs:null,error:"Heartbeat timed out; reconnecting"});ws.close(4000,"Heartbeat timeout");return;}const nonce=crypto.randomUUID();pingFlight={nonce,start:performance.now()};ws.send(JSON.stringify({type:"ping",nonce}))};
      clearInterval(pingTimer);pingTimer=setInterval(ping,5000);ping();
      const heartbeat = async () => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        const tabs = await chrome.tabs.query({});
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        report("connected", {tabCount: tabs.length});
        ws.send(JSON.stringify({type:"heartbeat",tab_count:tabs.length}));
        void expireConversations().catch(()=>{});
      };
      clearInterval(timer);
      timer = setInterval(heartbeat, 15000);
      await heartbeat();
      void drainLaunches();
    }
  };
  ws.onclose = async (event) => {
    if (socket !== ws) return;
    socket = undefined;idleEpoch++;idleEnabled=false;idleTargets=[];idleRestored=false;
    for(const job of jobs.values()){job.cancelled=true;if(job.tab)chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{});}
    clearInterval(timer);clearInterval(pingTimer);pingFlight=null;
    for(const p of studioPending.values()){clearTimeout(p.timer);p.reject(Error("Server disconnected"))}studioPending.clear();
    if ([4001, 4003].includes(event.code)) {
      await storage.set({enabled:false});
      report("error", {error:"Connection replaced or key rejected. Reconnect manually.",clientName:""});
      return;
    }
    report("offline", {clientName:"", tabCount:0,pingMs:null,clientId:null});
    const delay = Math.min(60000, 1000 * 2 ** Math.min(attempt++, 6)) * (0.8 + Math.random() * 0.4);
    reconnectTimer = setTimeout(() => { reconnectTimer = undefined; connect(); }, delay);
  };
  ws.onerror = () => { if (socket === ws) report("connecting", {error:"Connection interrupted"}); };
}
 // A fixed, local editor adapter. Only the exact mapped editable element
 // marked by the agent for the current authorized chat may be changed.
 async function composerTransaction(sender,message){
   if(sender.frameId!==0||!sender.tab?.id||!/^[-a-f0-9]{36}$/.test(message.token||""))throw Error("Invalid editor transaction");
   const job=[...jobs.values()].find(j=>j.tab===sender.tab.id&&j.chatArgs&&j.inserting&&!j.cancelled&&!j.submissionAttempted);
   if(!job||socket!==job.ws||new URL(sender.url).origin!==job.origin)throw Error("No authorized editor transaction");
   checkJob(job);
   const tab=await chrome.tabs.get(job.tab);
   if(new URL(tab.url).origin!==job.origin)throw Error("Website changed");
   const [r]=await chrome.scripting.executeScript({target:{tabId:job.tab,frameIds:[0]},world:"MAIN",args:[message.token,job.chatArgs.prompt,job.origin],func:(token,prompt,origin)=>{
     if(location.origin!==origin)return {error:"Website changed"};
     const elements=document.querySelectorAll('[data-wb-editor-transaction="'+token+'"]');
     if(elements.length!==1)return {error:"Editor transaction target changed"};
     const root=elements[0];
     if(!root.isContentEditable||!root.matches(".ProseMirror,.tiptap")||root.closest('[contenteditable=false],input[type=password]'))return {attempted:false};
     // Tiptap exposes its editor on the root in some versions. Do not search
     // arbitrary framework internals or invoke unrecognized page functions.
     const editor=root.editor,view=editor?.view||root.pmViewDesc?.view;
     if(!view||view.dom!==root||!view.state?.schema?.nodes?.paragraph||typeof view.dispatch!=="function")return {attempted:false};
     try{
       const schema=view.state.schema;
       const nodes=String(prompt).replace(/\r\n?/g,"\n").split("\n").map(line=>schema.nodes.paragraph.create(null,line?schema.text(line):undefined));
       const tr=view.state.tr.replaceWith(0,view.state.doc.content.size,nodes);
       view.dispatch(tr);
       return {attempted:true};
     }catch{return {attempted:true,error:"Native editor transaction failed; message not sent"}}
   }});
   return r?.result||{attempted:false};
 }
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if(message.type==="studio_frame"){
    if(!sender.url?.startsWith(chrome.runtime.getURL("studio.html")+"?")||!sender.tab?.id||sender.frameId===0){reply({error:"Unauthorized Studio frame"});return}
    studioFrame(sender,message).then(result=>reply({result}),e=>reply({error:e.message}));return true;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) {
    if(message.type==="composer_transaction"){
      composerTransaction(sender,message).then(reply,e=>reply({error:e.message}));return true;
    }
    if(message.type==="studio"&&sender.tab?.id&&sender.frameId===0){
      studioFromTab(sender,message).then(result=>reply({result}),e=>reply({error:e.message}));return true;
    }
    const job=jobs.get(message.id);
    if(message.type==="agent_stream_changed"&&job?.tab===sender.tab?.id&&sender.frameId===0&&!job.cancelled&&socket===job.ws){
      try{if(new URL(sender.url).origin!==job.origin)return}catch{return}
      job.streamDirty=true;job.streamWake?.();return;
    }
    if(message.type==="agent_delta" && job?.tab===sender.tab?.id && socket===job.ws && socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify({type:"rpc_delta",id:message.id,text:message.text}));
    return;
  }
  (async () => {
    await initialized;
    if (message.type === "connect") {
      endpoint(message.address);
      await storage.set({address:message.address,key:message.key,draftAddress:message.address,draftKey:message.key,enabled:true});
      attempt = 0; await connect();
    } else if (message.type === "disconnect") {
      await storage.set({enabled:false}); stop(); report("offline",{clientName:"",tabCount:0,error:"",pingMs:null,clientId:null});
    } else if(message.type==="prepare_studio"){
      const u=new URL(message.url);
      if(!["https:","http:"].includes(u.protocol)||u.username||u.password||!message.id)throw Error("Invalid website");
      if(state.status!=="connected")throw Error("Connect to WebBridge first");
      if(message.tabId!==null){
        const tab=await chrome.tabs.get(message.tabId);
        if(new URL(tab.url).origin!==u.origin)throw Error("Website changed");
      }
      const intent={id:message.id,url:u.href,tabId:message.tabId,expires:Date.now()+120000};
      pendingLaunches.set(intent.id,intent);
      await chrome.storage.session.set({["launch_"+intent.id]:intent});
      void drainLaunches();setTimeout(()=>void drainLaunches(),700);setTimeout(()=>void drainLaunches(),2500);
      return {state,queued:true};
    } else if(message.type==="finish_studio"){
      if(!message.granted){pendingLaunches.delete(message.id);await chrome.storage.session.remove("launch_"+message.id)}
      else void drainLaunches();
    } else if(message.type==="open_studio"){
      await launchStudio(message.tabId);
    } else if(message.type==="open_website_studio"){
      const u=new URL(message.url);
      if(!["https:","http:"].includes(u.protocol)||u.username||u.password||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Website permission required");
      const tab=await chrome.tabs.create({url:u.href,active:true});await waitForTab(tab.id);await launchStudio(tab.id);
    } else if(message.type==="reload_extension"){
      if(jobs.size||openingKeys.size||studioPending.size)throw Error("Wait for running operations before reloading");
      setTimeout(()=>chrome.runtime.reload(),100);
      return {state};
    } else if (message.type === "settings") {
      const {address,key,draftAddress,draftKey} = await storage.get(["address","key","draftAddress","draftKey"]); return {state,address:draftAddress??address,key:draftKey??key};
    } else if (message.type === "draft") {
      await storage.set({draftAddress:message.address,draftKey:message.key});
    }
    return {state};
  })().then(reply, e => reply({error:e.message}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === "reconnect"){void expireConversations().catch(()=>{});if(!socket&&!reconnectTimer)connect();void drainLaunches()}
});
chrome.alarms.create("reconnect", {periodInMinutes: 1});
connect();

async function rpc(ws,m){
 let terminal=null,openingKey=null,openingOrigin=null,allocation=null;
 const sendReply=(type,data)=>{if(socket===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,id:m.id,...data}))};
 const reply=(type,data)=>{
   if(type==="rpc_result"||type==="rpc_error")terminal={type,data};
   else sendReply(type,data);
 };
 try{
  if(!/^[a-f0-9-]{36}$/.test(m.profile))throw Error("Invalid profile");
  const url=new URL(m.url);
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password)throw Error("Invalid website");
  if(accountLocks.has(url.origin))throw Error("Website is busy");
  const conversation=m.args?.conversation;
  if(conversation&&!/^[a-f0-9-]{36}$/.test(conversation))throw Error("Invalid conversation ID");
  const key=conversation?"conversation_"+m.profile+"_"+conversation:"profile_"+m.profile;
  if(m.command==="conversation_open"){
    if(openingKeys.has(key))throw Error("Conversation allocation already in progress");
    openingKey=key;openingOrigin=url.origin;allocation={tab:null,ws,cancelled:false,origin:url.origin};jobs.set(m.id,allocation);openingKeys.add(key);openingOrigins.set(url.origin,(openingOrigins.get(url.origin)||0)+1);
  }
  const binding=await chrome.storage.session.get([key,expiredKey(key)]),prev=binding[key];
  if(prev&&ttlClosing.has(prev))throw Error("Conversation tab is expiring; start a new conversation");
  if(conversation&&binding[expiredKey(key)]&&!prev){
    if(m.command!=="conversation_open"||!m.args.rebuild_expired)throw Error("Conversation tab expired. Start a new conversation or send complete history.");
    await chrome.storage.session.remove(expiredKey(key));
  }
  if(m.command==="conversation_open"){
    if(!conversation||!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Grant website permission first");
    if(prev){
      checkJob(allocation);
      try{const tab=await chrome.tabs.get(prev);if(new URL(tab.url).origin===url.origin){await touchConversation(key,prev,url.origin,180000);reply("rpc_result",{result:{created:false,tab_id:prev}});return}}catch{}
      throw Error("Conversation tab is missing or changed; start a new conversation ID");
    }
    const home=new URL(m.args.home_url||url.origin+"/");
    if(home.origin!==url.origin||home.username||home.password)throw Error("Invalid home URL");
    const bindings=await chrome.storage.session.get(null);
    if(new Set([...Object.keys(bindings).filter(k=>k.startsWith("conversation_"+m.profile+"_")),...[...openingKeys].filter(k=>k.startsWith("conversation_"+m.profile+"_"))]).size>20)throw Error("Too many conversation tabs. Close an unused conversation tab first.");
    if([...jobs.values()].some(j=>j.recovering&&j.origin===url.origin))throw Error("Website recovery is in progress");
    const eligibleIdle=!m.args.private&&!m.args.account_profile&&!["private","button","current"].includes(m.args.session?.strategy);
    if(eligibleIdle){await restoreIdleOwnership();idlePreferred=[url.origin,m.profile];await chrome.storage.local.set({wb_idle_preferred:idlePreferred})}
    const spare=eligibleIdle?await takeIdle(url.origin,home.href,m.args,ws,m.profile):null;
    const tab=spare||await createManagedTab(home.href);
    if(!spare)await markManagedTab(tab,url.origin);
    const job=allocation;job.tab=tab.id;
    job.managedOpening=true;await managedActivity(job,true);
    try{
      checkJob(job);
      const args={...m.args,strategy:m.args.private?"private":"home",home_url:home.href};
      // A newly opened home page already represents a fresh chat. No New chat button required.
      if(m.args.private){await waitForTab(tab.id);await startSession(job,args)}
      else if(!spare){
        let ready=false;
        const until=Date.now()+25000;
        while(Date.now()<until){
          checkJob(job);
          try{if((await agentCall(job,"chat_ready",args)).ready){ready=true;break}}catch(e){if(/outside the approved origin/.test(e.message)){const current=await chrome.tabs.get(tab.id);if(current.url&&current.url!=="about:blank"&&current.status==="complete")throw e}}
          await pause(150);
        }
        if(!ready)throw Error("Could not verify an empty conversation on the Home URL");
      }
      checkJob(job);
      if(spare&&(!idleClaims.has(tab.id)||!idleEnabled||!idleTargets.some(t=>idleOrigin(t.url)===url.origin&&idleTargetKey(t)===idleClaims.get(tab.id).targetKey)))throw Error("Prepared tab ownership or settings changed; retry safely");
      if(accountLocks.has(url.origin)||[...jobs.values()].some(j=>j!==job&&j.recovering&&j.origin===url.origin))throw Error("Website session changed during allocation");
      await chrome.storage.session.set({[key]:tab.id,[ttlKey(key)]:{tab:tab.id,origin:url.origin,clientId:state.clientId,last:Date.now(),lease:Date.now()+180000}});
      // Binding and TTL lease are committed. This tab is no longer a spare.
      // Refill immediately, independently of the conversation's generation.
      if(spare){await finishIdleClaim(tab.id);idleReport("allocated","",m.profile);idleReport("replacing","",m.profile)}
      finishOpening(openingKey,openingOrigin);openingKey=null;
      if(eligibleIdle&&idleEnabled&&(!smartTabLimit||(await chrome.tabs.query({})).length<smartTabLimit)){
        const refillUntil=Date.now()+45000;
        while(Date.now()<refillUntil&&idleEnabled&&socket===ws){
          checkJob(job);
          if(idleTabs.get(url.origin)?.ready||idleRetry.has(url.origin))break;
          await maintainIdle();
          const refill=idleCreating.get(url.origin);
          if(refill){await Promise.race([refill.catch(()=>{}),pause(Math.max(0,refillUntil-Date.now()))]);break}
          if(!idleTargetMap().has(url.origin)||!await chrome.permissions.contains({origins:[url.origin+"/*"]}))break;
          await pause(100);
        }
        checkJob(job);
      }
      reply("rpc_result",{result:{created:true,tab_id:tab.id,idle_reused:!!spare}});
    }catch(e){if(spare){const entry=idleClaims.get(tab.id);if(entry){idleClaims.delete(tab.id);jobs.delete(m.id);await safeDisposeIdle(entry);await persistIdle()}}else{try{const current=await chrome.tabs.get(tab.id);if(!current.active&&!current.audible&&!current.pinned&&!studioTabs.has(tab.id)&&idleOrigin(current.url)===url.origin)await chrome.tabs.remove(tab.id)}catch{}}throw e}
    finally{if(spare)await finishIdleClaim(tab.id)}
    return;
  }
  if(m.command==="open"){
    if(prev){try{const t=await chrome.tabs.get(prev);if(new URL(t.url).origin===url.origin){await chrome.tabs.update(prev,{active:true});reply("rpc_result",{result:{tab_id:prev}});return}}catch{}}
    const tab=await chrome.tabs.create({url:url.href,active:true});
    await chrome.storage.session.set({[key]:tab.id});
    reply("rpc_result",{result:{tab_id:tab.id}});return;
  }
  if(accountLocks.has(url.origin))throw Error("Website is busy");
  if(!["capture","chat","record","workflow","health","close","reload","start_session"].includes(m.command))throw Error("Unsupported command");
  if(!prev)throw Error("Profile tab missing; reopen it in dashboard");
  const tab=await chrome.tabs.get(prev);
  if(new URL(tab.url).origin!==url.origin)throw Error("Profile navigated outside configured website");
  if(m.command==="close"){await chrome.tabs.remove(prev);await chrome.storage.session.remove(key);reply("rpc_result",{result:{status:"closed"}});return}
  if(m.command==="reload"){await chrome.tabs.reload(prev);reply("rpc_result",{result:{status:"reloaded"}});return}
  if(!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Open extension on website and click Allow this website");
  if([...jobs.values()].some(j=>j.tab===prev))throw Error("Profile tab is busy");
   if([...jobs.values()].some(j=>j.recovering&&j.origin===url.origin))throw Error("Website recovery is in progress");
  if(ttlClosing.has(prev)||openingKeys.has(key)||accountLocks.has(url.origin))throw Error("Conversation allocation or expiry in progress");
  const job={tab:prev,ws,cancelled:false,origin:url.origin,conversationKey:conversation?key:null};jobs.set(m.id,job);
  if(conversation)await managedActivity(job,true);
  if(m.command==="chat"){
    job.chatArgs=m.args;job.streamId=m.id;
    try{const result=await runChat(job,m.args,reply);reply("rpc_result",{result});return}
    catch(e){
      if(job.ruleFired)throw e;
      if(m.args?.allow_recovery&&m.args.fallback?.enabled&&!job.cancelled){
        const failure=(!job.submissionAttempted||/Send control not found or disabled/.test(e.message))?"send_failed":/No new assistant response|Response did not finish/.test(e.message)?"response_failed":null;
        if(failure){
          let snap;try{snap=await agentCall(job,"chat_snapshot",m.args)}catch{}
          await checkFallback(job,m.args,reply,"failure",snap,{failure,elapsed:job.submitAt?Date.now()-job.submitAt:0,answer:job.lastAnswer||""});
        }
      }
      const config=m.args?.recovery;
      const eligible=m.args?.allow_recovery&&config?.enabled&&!job.cancelled&&socket===job.ws&&
       ((!job.submissionAttempted&&config.on_send_failure&&/Input not found|Input unavailable|Missing locator|Send control not found|Element not found/i.test(e.message))||
       (job.submissionAttempted&&config.on_response_failure&&/No new assistant response|Response did not finish/i.test(e.message)));
      // Explicit send failure is known to have happened before a click.
      const sendFailure=m.args?.allow_recovery&&config?.enabled&&config.on_send_failure&&!job.cancelled&&!job.submitted&&/Send control not found or disabled/.test(e.message);
      if(!eligible&&!sendFailure)throw e;
      job.recovering=true;
      reply("rpc_progress",{phase:"recovering",reasoning:"",stop:false});
      try{
        await recoverSite(job,m.args,config);
      }catch(recoveryError){throw Error(e.message+" | Recovery failed: "+recoveryError.message)}
      throw Error(e.message+" | Recovery completed. Request was not resent.");
    }
  }
  if(m.command==="workflow"){
    try{
      const preset=m.args.reasoning_preset&&String(m.args.action||"").startsWith("reasoning_");
      const signature=preset?JSON.stringify([m.args.action,m.args.steps,m.args.value]):null;
      const cacheKey=job.conversationKey||"tab_"+job.tab;
      const reasonKey="wb_reasoning_"+job.tab;
      const saved=reasoningApplied.get(job.tab)||(await chrome.storage.session.get(reasonKey))[reasonKey];
      const verify=m.args.reasoning_verify?.operation==="verify"?m.args.reasoning_verify:null;
      let verified=false;
      if(preset&&verify){try{verified=(await agentCall(job,"workflow_probe",{...m.args,step:verify})).matches===true}catch{}}
      if(preset&&(verified||(!verify&&saved?.signature===signature&&saved.key===cacheKey))){
        reasoningApplied.set(job.tab,{signature,key:cacheKey});await chrome.storage.session.set({[reasonKey]:{signature,key:cacheKey}});
        for(let i=0;i<m.args.steps.length;i++)reply("rpc_progress",{phase:"workflow",reasoning:"",stop:false,action:m.args.action,step:i+1,total:m.args.steps.length,operation:m.args.steps[i].operation,status:"skipped"});
        reply("rpc_result",{result:{status:"completed",steps:m.args.steps.length,cached:true,verified}});return;
      }
      if(preset||["activate_model","new_chat","private_chat"].includes(m.args.action)){reasoningApplied.delete(job.tab);await chrome.storage.session.remove(reasonKey)}
      const result=await runWorkflow(job,m.args,reply);
      if(preset&&verify){
        let ok=false;
        for(let i=0;i<20;i++){checkJob(job);try{if((await agentCall(job,"workflow_probe",{...m.args,step:verify})).matches){ok=true;break}}catch{}await pause(250)}
        if(!ok)throw Error("Reasoning verification failed after selection; no message sent");
      }
      if(preset){reasoningApplied.set(job.tab,{signature,key:cacheKey});await chrome.storage.session.set({[reasonKey]:{signature,key:cacheKey}})}
      reply("rpc_result",{result});return
    }
    catch(e){
      if(m.args.allow_recovery&&m.args.fallback?.enabled&&!job.cancelled){
        let snap;try{snap=await agentCall(job,"chat_snapshot",m.args)}catch{}
        try{await checkFallback(job,m.args,reply,"failure",snap,{failure:"workflow_failed",elapsed:0,answer:""})}
        catch(f){throw Error(e.message+" | "+f.message)}
      }
      throw e;
    }
  }
  if(m.command==="start_session"){
    const result=await startSession(job,m.args);reply("rpc_result",{result});return;
  }
  if(["capture","record"].includes(m.command))await chrome.tabs.update(prev,{active:true});
  await chrome.scripting.executeScript({target:{tabId:prev},files:["i18n.js","agent.js"]});
  const result=await chrome.tabs.sendMessage(prev,{type:"agent_command",id:m.id,command:m.command,args:m.args,language:(await storage.get("wb_language")).wb_language});
  if(result?.error)throw Error(result.error);
  reply("rpc_result",{result:result.result});
 }catch(e){reply("rpc_error",{error:e.message||"Browser operation failed"})}
 finally{const job=jobs.get(m.id);if(job?.stopTask)await job.stopTask;
   if(job?.streamId){job.streamWake?.();await chrome.tabs.sendMessage(job.tab,{type:"agent_command",command:"stream_watch_stop",args:{watch_id:job.streamId}},{frameId:0}).catch(()=>{});}

   if(job?.conversationKey){
     const lease=m.command==="chat"&&(job.submitted||job.submissionAttempted)&&terminal?.type!=="rpc_result"?120000:m.command==="workflow"&&terminal?.type==="rpc_result"?15000:0;
     try{if((await chrome.storage.session.get(job.conversationKey))[job.conversationKey]===job.tab)await touchConversation(job.conversationKey,job.tab,job.origin,lease)}catch{}
   }
   if(job?.tab&&(job.managedOpening||job.conversationKey))await managedActivity(job,false);
   jobs.delete(m.id);
   finishOpening(openingKey,openingOrigin);
   if(job?.recovering)scheduleIdle(250);
   // A following command must never see the previous job as busy after its result.
   if(terminal)sendReply(terminal.type,terminal.data);
 }
}

function studioRequest(operation,data={}){
 if(state.status!=="connected"||!socket||socket.readyState!==WebSocket.OPEN)return Promise.reject(Error("WebBridge is offline"));
 const id=crypto.randomUUID();
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{studioPending.delete(id);reject(Error("Server response timed out"))},["validate","variant_validate"].includes(operation)?270000:20000);
  studioPending.set(id,{resolve,reject,timer});
  try{socket.send(JSON.stringify({type:"studio_request",id,operation,data}))}catch(e){clearTimeout(timer);studioPending.delete(id);reject(e)}
 });
}
async function studioFromTab(sender,m){
 const tabId=sender.tab.id, tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 if(!studioTabs.has(tabId)||new URL(sender.url).origin!==u.origin||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Studio is not authorized on this tab");
 if(!["list","create","import","bind","element","workflow","validate","session","fallback","cancel_validation","variant_save","variant_delete","variant_validate"].includes(m.operation))throw Error("Unsupported studio operation");
 const data=m.data||{};
 if(m.operation==="list"){
   const bindings=await chrome.storage.session.get(null);
   return (await studioRequest("list")).filter(x=>new URL(x.url).origin===u.origin).map(x=>({...x,attached:bindings["profile_"+x.profile]===tabId}));
 }
 if(m.operation==="create"||m.operation==="import"){
   if([...jobs.values()].some(j=>j.tab===tabId))throw Error("Tab is busy");
   const old=(await chrome.storage.session.get(null));
   if(Object.entries(old).some(([k,v])=>k.startsWith("profile_")&&v===tabId))throw Error("This tab already belongs to a model. Open a separate tab for another model.");
   const actual=new URL(u.origin+u.pathname);
   const result=await studioRequest(m.operation,{...data,url:actual.href,tab_id:tabId});
   await chrome.storage.session.set({["profile_"+result.profile]:tabId});return result;
 }
 const list=await studioRequest("list"),model=list.find(x=>x.name===data.name&&new URL(x.url).origin===u.origin);
 if(!model)throw Error("Model does not belong to this website/client");
 const key="profile_"+model.profile;
 if(m.operation==="bind"){
   const old=await chrome.storage.session.get(null);
   if(Object.entries(old).some(([k,v])=>k.startsWith("profile_")&&k!==key&&v===tabId))throw Error("Tab already assigned to another model");
   if([...jobs.values()].some(j=>j.tab===tabId||j.tab===old[key]))throw Error("Tab is busy");
   const result=await studioRequest("bind",{name:model.name,tab_id:tabId,provider_mode:data.provider_mode===true});await chrome.storage.session.set({[key]:tabId});return result;
 }
 if((await chrome.storage.session.get(key))[key]!==tabId)throw Error("Attach this tab to the model first");
 if(m.operation!=="cancel_validation"&&[...jobs.values()].some(j=>j.tab===tabId))throw Error("Tab is busy");
 return studioRequest(m.operation,data);
}
async function studioFrame(sender,m){
 const tabId=sender.tab.id, tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 const frameURL=new URL(sender.url), expected=new URL(frameURL.searchParams.get("site"));
 if(!studioTabs.has(tabId)||expected.origin!==u.origin||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Studio is not authorized on this tab");
 const data=m.data||{};
 if(m.operation==="accounts")return accountAction(tabId,u.origin,data);
 if(m.operation==="recovery_permission")return {allowed:await chrome.permissions.contains({permissions:["browsingData"]})};
 if(m.operation==="current_page")return {url:tab.url,busy:[...jobs.values()].some(j=>j.tab===tabId)};
 if(["frame_ready","visibility","resize","move","close"].includes(m.operation)){
   if(m.operation==="frame_ready")frameReady.add(tabId);
   if(m.operation==="close"){studioOrigins.delete(tabId);await chrome.storage.session.remove("studio_"+tabId)}
   if(m.operation==="resize"&&(!Number.isFinite(data.height)||data.height<0))throw Error("Invalid frame height");
   if(m.operation==="move"&&(!Number.isFinite(data.dx)||!Number.isFinite(data.dy)))throw Error("Invalid frame position");
   return chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:m.operation,data},{frameId:0});
 }
 if(["local_capture","local_test","local_record","local_workflow","local_phase","local_rule_snapshot"].includes(m.operation)){
   if([...jobs.values()].some(j=>j.tab===tabId))throw Error("Browser operation in progress");
   if(m.operation==="local_workflow"&&data.reasoning_preset){
     const key="studio-workflow-"+crypto.randomUUID(),job={tab:tabId,ws:socket,cancelled:false,origin:u.origin};
     jobs.set(key,job);
     try{return await runWorkflow(job,data)}finally{jobs.delete(key)}
   }
   if(m.operation==="local_rule_snapshot"){
     const result=await chrome.tabs.sendMessage(tabId,{type:"agent_command",command:"chat_snapshot",args:data},{frameId:0});
     if(result?.error)throw Error(result.error);
     return result?.result;
   }
   const hiding=["local_capture","local_record"].includes(m.operation);
   if(hiding)await chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:"visibility",data:{visible:false}},{frameId:0});
   try{
     const result=await chrome.tabs.sendMessage(tabId,{type:"studio_local",operation:m.operation,data,language:(await storage.get("wb_language")).wb_language},{frameId:0});
     if(result?.error)throw Error(result.error);
     return result?.result;
   }finally{
     if(hiding)await chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:"visibility",data:{visible:true}},{frameId:0}).catch(()=>{});
   }
 }
 return studioFromTab({...sender,url:tab.url},{operation:m.operation,data});
}
async function launchStudio(tabId){
 releaseIdleUser(tabId);
 const tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 if(!["https:","http:"].includes(u.protocol)||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Grant this website access first");
 if(state.status!=="connected")throw Error("Connect to WebBridge first");
 studioTabs.add(tab.id);studioOrigins.set(tab.id,u.origin);await chrome.storage.session.set({["studio_"+tab.id]:u.origin});
 await chrome.scripting.executeScript({target:{tabId:tab.id},files:["i18n.js","agent.js","studio.js"]});
 const deadline=Date.now()+6000;
 while(Date.now()<deadline){
   if(frameReady.has(tabId)){await chrome.action.setBadgeText({tabId,text:""});return}
   await new Promise(r=>setTimeout(r,150));
 }
 throw Error("Studio did not load. Refresh the website and open it again; its security policy may block embedded panels.");
}
async function drainLaunches(){
 if(draining){drainAgain=true;return}
 draining=true;
 try{
   do{
     drainAgain=false;
     const stored=await chrome.storage.session.get(null);
     for(const [key,value] of Object.entries(stored))if(key.startsWith("launch_")&&!pendingLaunches.has(value.id))pendingLaunches.set(value.id,value);
     for(const intent of [...pendingLaunches.values()]){
       if(launchRunning.has(intent.id))continue;
       if(intent.expires<Date.now()){pendingLaunches.delete(intent.id);await chrome.storage.session.remove("launch_"+intent.id);continue}
       if(state.status!=="connected")continue;
       launchRunning.add(intent.id);
       try{
         const u=new URL(intent.url);
         if(!await chrome.permissions.contains({origins:[u.origin+"/*"]}))continue;
         // Single drain loop prevents duplicate tabs even when events arrive together.
         if(!pendingLaunches.has(intent.id))continue;
         pendingLaunches.delete(intent.id);await chrome.storage.session.remove("launch_"+intent.id);
         let tabId=intent.tabId;
         if(tabId===null){const tab=await chrome.tabs.create({url:u.href,active:true});tabId=tab.id;await waitForTab(tabId)}
         if(new URL((await chrome.tabs.get(tabId)).url).origin!==u.origin)throw Error("Website redirected. Open the extension on the new page.");
         await launchStudio(tabId);report(state.status,{error:""});
       }catch(e){report(state.status,{error:e.message});if(intent.tabId!==null)await chrome.action.setBadgeText({tabId:intent.tabId,text:"!"}).catch(()=>{})}
       finally{launchRunning.delete(intent.id)}
     }
   }while(drainAgain)
 }finally{draining=false}
}
chrome.permissions.onRemoved.addListener(()=>scheduleIdle());
chrome.permissions.onAdded.addListener(()=>{scheduleIdle();void drainLaunches();setTimeout(()=>void drainLaunches(),500)});
async function waitForTab(tabId){
 if((await chrome.tabs.get(tabId)).status==="complete")return;
 await new Promise((resolve,reject)=>{
  const finish=()=>{clearTimeout(timer);chrome.tabs.onUpdated.removeListener(listener);resolve()};
  const listener=(id,change)=>{if(id===tabId&&change.status==="complete")finish()};
  const timer=setTimeout(()=>{chrome.tabs.onUpdated.removeListener(listener);reject(Error("Website is still loading. Open Studio after it loads."))},20000);
  chrome.tabs.onUpdated.addListener(listener);
  chrome.tabs.get(tabId).then(t=>{if(t.status==="complete")finish()}).catch(()=>{clearTimeout(timer);chrome.tabs.onUpdated.removeListener(listener);reject(Error("Website tab was closed"))});
 });
}
chrome.tabs.onRemoved.addListener(async id=>{
 reasoningApplied.delete(id);void chrome.storage.session.remove("wb_reasoning_"+id).catch(()=>{});
 void chrome.storage.session.remove(managedTabKey(id)).catch(()=>{});void chrome.storage.local.remove(managedTabKey(id)).catch(()=>{});
 releaseIdleUser(id);
 studioTabs.delete(id);frameReady.delete(id);studioOrigins.delete(id);await chrome.storage.session.remove("studio_"+id);
 const bindings=await chrome.storage.session.get(null);
 const stale=Object.entries(bindings).filter(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===id).map(([k])=>k);
 if(stale.length)await chrome.storage.session.remove([...stale,...stale.filter(k=>k.startsWith("conversation_")).map(ttlKey)]);
});

const previouslyActive=new Map();
chrome.tabs.onActivated.addListener(async({tabId,windowId})=>{
 // Viewing a spare does not consume it; only a committed conversation does.
 const previous=previouslyActive.get(windowId);previouslyActive.set(windowId,tabId);
 const all=await chrome.storage.session.get(null);
 for(const [key,meta] of Object.entries(all))if(key.startsWith("ttl_meta_conversation_")&&(meta?.tab===tabId||meta?.tab===previous)){
   await chrome.storage.session.set({[key]:{...meta,last:Date.now()}});
 }
});
chrome.tabs.onUpdated.addListener((id,change)=>{
 if(change.status==="complete"){const job=[...jobs.values()].find(j=>j.tab===id&&!j.cancelled&&(j.managedOpening||j.conversationKey));if(job)void managedActivity(job,true);}
 if(change.url||change.pinned||change.audible){const entry=[...idleTabs.values(),...idleClaims.values()].find(e=>e.id===id);if(entry&&(change.pinned||change.audible||(entry.ready&&change.url&&idleHome(change.url)!==(entry.resolvedHome||entry.home)&&change.url!=="about:blank")))releaseIdleUser(id)}
 if(change.url||change.status==="complete")void maintainStudio(id,change);
});
async function maintainStudio(id,change){
 const expected=studioOrigins.get(id)||(await chrome.storage.session.get("studio_"+id))["studio_"+id];
 if(!expected)return;
 try{
   const tab=await chrome.tabs.get(id);
   if(new URL(tab.url).origin!==expected){studioTabs.delete(id);frameReady.delete(id);studioOrigins.delete(id);await chrome.storage.session.remove("studio_"+id);return}
   // A history.pushState is not a new document. Keep the existing frame authorized.
   const probe=await chrome.tabs.sendMessage(id,{type:"studio_host",operation:"probe",data:{}},{frameId:0}).catch(()=>null);
   if(probe?.ok){studioTabs.add(id);return}
   if(tab.status!=="complete"||restoring.has(id)||state.status!=="connected")return;
   restoring.add(id);frameReady.delete(id);
   try{await launchStudio(id)}finally{restoring.delete(id)}
 }catch(e){report(state.status,{error:e.message})}
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function checkJob(job){if(job.cancelled||socket!==job.ws)throw Error("Operation cancelled; website generation may continue")}
async function agentCall(job,command,args,retry=true){
 checkJob(job);
 const tab=await chrome.tabs.get(job.tab);
 if(new URL(tab.url).origin!==job.origin)throw Error("Website navigated outside the approved origin");
 const send=()=>chrome.tabs.sendMessage(job.tab,{type:"agent_command",command,args},{frameId:0});
 let r;
 try{r=await send()}catch(e){
   if(!retry)throw e;
   await chrome.scripting.executeScript({target:{tabId:job.tab},files:["i18n.js","agent.js"]});
   r=await send();
 }
 if(!r)throw Error("Website did not respond");
 if(r.error)throw Error(r.error);
 return r.result;
}
async function waitStreamChange(job,ms){
 if(job.streamDirty){job.streamDirty=false;return}
 await new Promise(resolve=>{
   let timer;
   const finish=()=>{clearTimeout(timer);job.streamWake=null;job.streamDirty=false;resolve()};
   job.streamWake=finish;timer=setTimeout(finish,ms);
 });
}
async function runChat(job,args,reply){
 const started=Date.now();
 const noResponseMs=args.allow_recovery&&args.recovery?.enabled?Math.max(10000,Math.min(90000,(args.recovery.no_response_seconds||55)*1000)):90000;
 let baseline;
 reply("rpc_progress",{phase:"preparing_input",reasoning:"",stop:false});
 if(args.allow_recovery&&args.fallback?.enabled){
   const initial=await agentCall(job,"chat_snapshot",args);
   await checkFallback(job,args,reply,"before_send",initial,{elapsed:0,answer:""});
 }
 // Wait for dynamic composer; preparation can be retried only before submission.
 while(Date.now()<started+10000){
   checkJob(job);try{job.inserting=true;baseline=await agentCall(job,"chat_prepare",args);break}catch(e){if(!/not found|Missing locator|Receiving end|message port|Input unavailable/i.test(e.message))throw e;await pause(250)}finally{job.inserting=false}
 }
 if(!baseline)throw Error("Input not found on current page. Capture a Home or In-chat hint.");
 reply("rpc_progress",{phase:"input_ready",reasoning:"",stop:false,elapsed_ms:Date.now()-started,prepare_ms:baseline.prepare_ms,paste_ms:baseline.paste_ms,snapshot_ms:baseline.snapshot_ms,chars:args.prompt.length,insert_method:baseline.insert_method,verification:baseline.verification});
 reply("rpc_progress",{phase:"sending",reasoning:"",stop:false});
 let observerActive=false;
 try{const r=await agentCall(job,"stream_watch_start",{...args,watch_id:job.streamId});observerActive=!!r?.watching}catch{}
 reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,stream_source:observerActive?"observer+poll":"poll"});
 const sendStarted=Date.now();
 job.submissionAttempted=true;
 let submittedResult,clickOutcome="clicked";
 try{submittedResult=await agentCall(job,"chat_submit",args,false)}catch(e){
   if(/message not sent|Send control not found or disabled|Missing locator|Input unavailable/i.test(e.message)){
     job.submissionAttempted=false;
     reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:"not_clicked"});
     throw e;
   }
   if(!/message port|message channel|Receiving end|frame was removed/i.test(e.message))throw e;
   clickOutcome="uncertain";
 }
 reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:clickOutcome});
 // A resolved click is not an accepted submission. Check independent DOM evidence.
 // Never click twice after an uncertain or completed click.
 const confirmUntil=Date.now()+15000;
 let evidence="",lastSubmission=null,emptySince=0;
 while(Date.now()<confirmUntil){
   checkJob(job);
   try{
     const current=await agentCall(job,"submission_state",args);
     lastSubmission=current;
     const before=baseline.submission;
     if(current.generating){evidence="generation";break}
     if(before&&current.matchingUsers>before.matchingUsers){evidence="new_user_turn";break}
     if(current.responses>baseline.responses.length){evidence="new_response";break}
     if(current.composer==="empty"&&before?.composer==="unchanged"&&clickOutcome==="clicked"){
       if(!emptySince)emptySince=Date.now();
       if(Date.now()-emptySince>=500){evidence="composer_cleared";break}
     }else emptySince=0;
   }catch(e){if(/outside the approved origin|cancelled/i.test(e.message))throw e}
   await pause(250);
 }
 if(!evidence){
   reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,send_status:"unconfirmed",send_evidence:lastSubmission?.composer||"missing"});
   throw Error("Send outcome unconfirmed; automatic resubmission blocked. Inspect the allocated tab before retrying.");
 }
 job.submitted=true;job.submitAt=Date.now();const deadline=sendStarted+150000;
 reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,send_status:"confirmed",send_evidence:evidence,elapsed_ms:Date.now()-sendStarted,verification:submittedResult?.verification});
 let last="",changed=Date.now(),sawStop=false,lastError="",reasoning="",progressKey="",lastActivity=job.submitAt;
 const oldReasoning=new Map();for(const r of baseline.reasoning||[])oldReasoning.set(r.text,(oldReasoning.get(r.text)||0)+1);
 const oldCounts=new Map();for(const r of baseline.responses)oldCounts.set(r.text,(oldCounts.get(r.text)||0)+1);
 while(Date.now()<deadline){
   checkJob(job);
   let snap;try{snap=await agentCall(job,"chat_snapshot",args)}catch(e){
     if(/outside the approved origin|cancelled/i.test(e.message))throw e;
     lastError=e.message;await pause(300);continue
   }
   const seen=new Map(),oldIds=new Map(baseline.responses.map(r=>[r.id,r.text]));
   const newRows=[];
   for(const r of snap.responses){
     seen.set(r.text,(seen.get(r.text)||0)+1);
     const prior=snap.doc===baseline.doc?oldIds.get(r.id):undefined;
     // New DOM identity alone is insufficient: frameworks often remount all old messages.
     if(prior===r.text)continue;
     if(prior!==undefined){
       if(r.text.startsWith(prior)&&r.text.length>prior.length)newRows.push(r.text.slice(prior.length).trimStart());
       else if(snap.responses.length===1&&r.text!==prior)newRows.push(r.text);
       continue;
     }
     if(seen.get(r.text)>(oldCounts.get(r.text)||0))newRows.push(r.text);
   }
   const t=newRows.at(-1);
   // Exact validation response in a newly added/changed author-marked turn is a valid probe.

   // A rendered answer can be replaced, shortened, or temporarily removed.
   // Send cumulative snapshots; the dashboard may replace previous text.
   const next=t||"";
   if(next!==last){last=next;changed=Date.now();reply("rpc_delta",{text:last})}
   const seenReason=new Map(),oldReasonIds=new Map((baseline.reasoning||[]).map(r=>[r.id,r.text]));
   const newReason=[];
   for(const r of snap.reasoning||[]){
     seenReason.set(r.text,(seenReason.get(r.text)||0)+1);
     if(snap.doc===baseline.doc&&oldReasonIds.get(r.id)===r.text)continue;
     if(seenReason.get(r.text)>(oldReasoning.get(r.text)||0))newReason.push(r.text);
   }
   if(newReason.length){const value=newReason.join("\n\n").slice(0,100000);if(value!==reasoning){reasoning=value;changed=Date.now()}}
   const progress={reasoning:args.include_reasoning?reasoning:"",phase:snap.thinking?"thinking":last?"responding":snap.stop?"generating":"waiting",stop:!!snap.stop};
   const key=JSON.stringify(progress);
   if(key!==progressKey){progressKey=key;reply("rpc_progress",progress)}
   job.lastAnswer=last;
   if(args.allow_recovery&&args.fallback?.enabled)await checkFallback(job,args,reply,"waiting",snap,{elapsed:Date.now()-job.submitAt,answer:last});
   if(snap.thinking)changed=Date.now();
   if(snap.thinking||snap.stop||newReason.length||next)lastActivity=Date.now();
   const stopping=!!snap.stop;sawStop=sawStop||stopping;
   const complete=!!snap.complete&&(snap.doc!==baseline.doc||snap.complete!==baseline.complete||sawStop&&!stopping);
   const quiet=Math.max(3000,Math.min(20000,(args.session?.quiet_seconds||6)*1000));
   // Only the server-generated validation probe knows the exact expected answer.
   // Do not shorten normal chats or override strict completion/active generation.
   const exactProbe=/^(PING-731|PONG-842)$/.test(args.validation_expected||"")&&last.trim()===args.validation_expected;
   const explicitDone=(complete||sawStop)&&!stopping;
   const waitMs=explicitDone?1400:exactProbe&&!args.session?.strict_completion&&!args.elements.stop&&!args.elements.completion?1500:quiet;
   if(exactProbe&&!snap.thinking&&!snap.stopNamed&&Date.now()-changed>1500)return last;
   if(last&&!snap.thinking&&!stopping&&(explicitDone||!args.session?.strict_completion)&&Date.now()-changed>waitMs)return last;
   if(!last&&!snap.thinking&&!stopping&&Date.now()-lastActivity>noResponseMs)throw Error("No new assistant response detected after the inactivity limit. Check whether the site responded and whether the In-chat response locator matches. (mapped="+(snap.responseCandidates??0)+", assistant_markers="+(snap.assistantMarkers??0)+", readable="+snap.responses.length+", baseline="+baseline.responses.length+")");
   await waitStreamChange(job,observerActive?250:75);
 }
 throw Error("Response did not finish in time. "+(lastError||(args.session?.strict_completion?"Required completion signal was not observed. Check Stop/Completion mapping.":"Check Stop/Completion mapping and response preview.")));
}
async function startSession(job,args){
 const url=new URL(args.home_url);
 if(url.origin!==job.origin||url.username||url.password)throw Error("Home URL must stay on the model website");
 if(args.strategy==="home"){
   await chrome.tabs.update(job.tab,{url:url.href});await waitForTab(job.tab);
 }else{
   const role=args.strategy==="private"?"private_chat":"new_chat";
   const steps=args.workflows?.[role]||(args.elements?.[role]?[{operation:"click",target:args.elements[role]}]:null);
   if(!steps){if(role==="new_chat"){return startSession(job,{...args,strategy:"home"})}throw Error("Configure "+role+" first")}
   // Private chat may only be exposed on the home page. Navigate there only when a configured home-scoped control requires it.
   if(steps[0]?.target?.phase==="home"&&new URL((await chrome.tabs.get(job.tab)).url).pathname!==url.pathname){
     await chrome.tabs.update(job.tab,{url:url.href});await waitForTab(job.tab);
   }
   await runWorkflow(job,{steps,value:"",session:args.session,elements:args.elements});
   await pause(500);await waitForTab(job.tab);
 }
 checkJob(job);
 // A successful click is not proof of a new or private conversation. Require a composer and no previous assistant messages.
 for(let i=0;i<35;i++){
   try{const snap=await agentCall(job,"chat_snapshot",args);const h=await agentCall(job,"health",{elements:args.elements,session:args.session});
     if(h.elements.input==="available"&&snap.responses.length===0&&(args.strategy!=="home"||new URL(snap.url).pathname===url.pathname)){
       if(args.strategy==="private"&&args.elements.private_indicator&&h.elements.private_indicator!=="available"){await pause(300);continue}
       return {status:"opened",strategy:args.strategy,private_indicator_verified:args.strategy==="private"&&!!args.elements.private_indicator};
     }
   }catch(e){if(/outside the approved origin|cancelled/i.test(e.message))throw e}
   await pause(300);
 }
 throw Error("Could not verify an empty conversation after "+args.strategy+". No message was sent.");
}


async function runWorkflow(job,args,reply=()=>{}){
 if(!Array.isArray(args.steps)||args.steps.length>50)throw Error("Invalid workflow");
 const report=(i,status)=>reply("rpc_progress",{phase:"workflow",reasoning:"",stop:false,action:args.action||"workflow",step:i+1,total:args.steps.length,operation:args.steps[i].operation,status});
 const probe=step=>agentCall(job,"workflow_probe",{...args,step});
 if(args.reasoning_preset&&args.steps.length===2&&args.steps[0].operation==="click"&&args.steps[1].operation==="verify"&&["class","aria-checked","aria-selected","aria-pressed","aria-valuenow","aria-valuetext"].includes(args.steps[1].check)){
   const state=await probe(args.steps[1]);
   if(state.available&&state.matches){report(0,"skipped");report(1,"skipped");return {status:"completed",steps:2}}
 }
 const perform=async step=>{
   const before=await agentCall(job,"chat_snapshot",args);
   try{await agentCall(job,"workflow",{...args,steps:[step]},false)}catch(e){
     if(step.operation!=="click"||!/message port|message channel|Receiving end|frame was removed/i.test(e.message))throw e;
     let changed=false;
     for(let i=0;i<20;i++){checkJob(job);await pause(250);try{const after=await agentCall(job,"chat_snapshot",args);if(after.doc!==before.doc||after.url!==before.url){changed=true;break}}catch{}}
     if(!changed)throw Error("Action interrupted; click outcome uncertain. No retry performed.");
   }
   await pause(250);
   const tab=await chrome.tabs.get(job.tab);
   if(tab.status==="loading"){
     if(!args.reasoning_preset){await waitForTab(job.tab);return}
     const until=Date.now()+25000;
     while(Date.now()<until){
       checkJob(job);
       try{const h=await agentCall(job,"health",args);if(h.elements?.input==="available")return}catch(e){if(/outside the approved origin|cancelled/i.test(e.message))throw e}
       await pause(250);
     }
     throw Error("Reasoning click completed but composer did not become available; outcome uncertain");
   }
 };
 for(let i=0;i<args.steps.length;i++){
   checkJob(job);const step=args.steps[i],next=args.steps[i+1],previous=args.steps[i-1];
   report(i,"running");
   try{
     if(args.reasoning_preset&&step.operation==="click"&&next&&["range","choose","click"].includes(next.operation)){
       // The next control is the actual evidence that a menu is open.
       const p=await probe(next);
       if(p.available){report(i,"skipped");continue}
       const trigger=await probe(step);
       if(trigger.expanded==="true"){
         // An opening animation or slow render is not a reason to toggle the menu shut.
         let ready=false;
         for(let n=0;n<15;n++){checkJob(job);await pause(150);if((await probe(next)).available){ready=true;break}}
         if(ready){report(i,"skipped");continue}
         throw Error("Menu reports open but its recorded control is unavailable");
       }
     }
     if(args.reasoning_preset&&["range","choose","verify"].includes(step.operation)){
       let p=await probe(step);
       if(p.available&&p.matches){report(i,"skipped");continue}
       try{await perform(step)}catch(e){
         // Retry only an idempotent value assignment or a read-only check.
         // A menu may be reopened once only when its explicit state says closed.
         if(/cancelled|outside the approved origin|protected:.*Ambiguous|interrupted/i.test(e.message))throw e;
         p=await probe(step);
         if(p.available&&p.matches){report(i,"done");continue}
         if(!p.available&&previous?.operation==="click"&&["range","choose"].includes(step.operation)){
           const trigger=await probe(previous);
           if(trigger.available&&trigger.expanded==="false"){
             report(i,"retrying");await perform(previous);
             p=await probe(step);
           }
         }
         if(!p.available)throw e;
         report(i,"retrying");await perform(step);
       }
     }else if(args.reasoning_preset&&step.operation==="click"&&previous?.operation==="click"){
       let p=await probe(step);
       if(p.available&&p.selected){report(i,"skipped");continue}
       for(let n=0;!p.available&&n<20;n++){checkJob(job);await pause(250);p=await probe(step)}
       if(!p.available){
         const trigger=await probe(previous);
         if(trigger.available&&trigger.expanded==="false"){
           report(i,"retrying");await perform(previous);
           for(let n=0;n<20;n++){checkJob(job);p=await probe(step);if(p.available)break;await pause(250)}
         }
       }
       if(!p.available)throw Error("Reasoning option unavailable before click; verify recorded Home/In-chat locator");
       if(p.selected){report(i,"skipped");continue}
       await perform(step);
     }else await perform(step);
     report(i,"done");
   }catch(e){
     report(i,"failed");
     throw Error((args.action||"workflow")+" · step "+(i+1)+"/"+args.steps.length+" ("+step.operation+"): "+e.message);
   }
 }
 return {status:"completed",steps:args.steps.length};
}

async function recoverSite(job,args,config){
 checkJob(job);
 if(!Array.isArray(config.steps)||!config.steps.length||config.steps.length>3||new Set(config.steps).size!==config.steps.length||config.steps.some(x=>!["reload","home","clear_site_data"].includes(x)))throw Error("Invalid recovery steps");
 const tab=await chrome.tabs.get(job.tab),home=new URL(args.session?.home_url||job.origin+"/");
 if(new URL(tab.url).origin!==job.origin||home.origin!==job.origin||home.username||home.password)throw Error("Recovery must stay on the approved website");
 if(!await chrome.permissions.contains({origins:[job.origin+"/*"]}))throw Error("Website permission not granted");
 if(openingOrigins.has(job.origin)||[...jobs.values()].some(j=>j!==job&&j.origin===job.origin))throw Error("Another operation is active on this website");
 await invalidateIdle(job.origin);
 const cooldownKey="recovery_last_"+job.origin;
 if(Date.now()-((await chrome.storage.session.get(cooldownKey))[cooldownKey]||0)<60000)throw Error("Recovery cooldown is active");
 if(config.steps.includes("clear_site_data")){
   if(tab.incognito)throw Error("Site data recovery is not available in incognito");
   if(args.recovery_data_allowed===false)throw Error("Site-data recovery disabled in dashboard");
   if(!await chrome.permissions.contains({permissions:["browsingData"]}))throw Error("Browser permission not granted");
 }
 await chrome.storage.session.set({[cooldownKey]:Date.now()});
 // If generation may still be running, attempt a positively identified Stop before navigation.
 if(job.submissionAttempted){try{await chrome.tabs.sendMessage(job.tab,{type:"agent_stop_generation",args},{frameId:0})}catch{}}
 for(const step of config.steps){
   checkJob(job);
   if(new URL((await chrome.tabs.get(job.tab)).url).origin!==job.origin)throw Error("Recovery navigation left the approved website");
   if(step==="clear_site_data"){
     // Session storage is tab-specific; persistent data is scoped by Chrome to the origin
     // except cookies, which Chrome scopes to the registrable domain.
     await chrome.scripting.executeScript({target:{tabId:job.tab},func:()=>{sessionStorage.clear();localStorage.clear()}});
     await chrome.browsingData.remove({origins:[job.origin],since:0},{cookies:true,localStorage:true,indexedDB:true,cacheStorage:true,serviceWorkers:true});
     const vault=await accountVault(job.origin),active=vault.accounts.find(a=>a.id===vault.active);
     if(active){active.snapshot=null;active.updated=Date.now();await storage.set({[accountKey(job.origin)]:vault})}
     checkJob(job);await chrome.tabs.update(job.tab,{url:home.href});await waitForTab(job.tab);
   }else if(step==="home"){await chrome.tabs.update(job.tab,{url:home.href});await waitForTab(job.tab)}
   else{await chrome.tabs.reload(job.tab);await waitForTab(job.tab)}
 }
 if(new URL((await chrome.tabs.get(job.tab)).url).origin!==job.origin)throw Error("Recovery navigation left the approved website");
}


function matchRule(rule,snap,state){
 const tri=(op,values)=>op==="or"?(values.includes(true)?true:values.includes(null)?null:false):(values.includes(false)?false:values.includes(null)?null:true);
 const negate=(value,not)=>value===null?null:not?!value:value;
 const condition=c=>{
   let v=null;
   if(c.kind==="exists"||c.kind==="missing"){const found=snap?.selectorStates?.[c.selector];if(typeof found==="boolean")v=c.kind==="exists"?found:!found}
   else if(c.kind==="no_response")v=state.elapsed>=(c.seconds||6)*1000&&!state.answer;
   else if(c.kind==="send_failed"||c.kind==="response_failed"||c.kind==="workflow_failed")v=state.failure===c.kind;
   else if(c.kind==="generating")v=snap?!!(snap.stop||snap.thinking):null;
   else if(c.kind==="response_received")v=!!state.answer;
   return negate(v,c.negate);
 };
 return tri(rule.operator,(rule.groups||[]).map(g=>negate(tri(g.operator,g.conditions.map(condition)),g.negate)))===true;
}
async function checkFallback(job,args,reply,stage,snap,state){
 if(job.ruleFired||!args.allow_recovery||!args.fallback?.enabled)return;
 const rule=args.fallback.rules.find(r=>r.enabled&&r.stage===stage&&matchRule(r,snap,state));
 if(!rule)return;
 checkJob(job);job.ruleFired=true;job.recovering=true;
 reply("rpc_progress",{phase:"recovering",reasoning:"",stop:false});
 let result="";
 try{
   const steps=rule.actions.filter(x=>["reload","home","clear_site_data"].includes(x));
   if(rule.actions.includes("stop")&&job.submissionAttempted){
     const result=await chrome.tabs.sendMessage(job.tab,{type:"agent_stop_generation",args},{frameId:0}).catch(()=>null);
     if(!result?.result?.stopped&&!steps.length)throw Error("No verified Stop control available");
   }
   if(steps.length)await recoverSite(job,args,{steps});
   result=" | Recovery completed. Request was not resent.";
 }catch(e){result=" | Recovery failed: "+e.message}
 throw Error("Fallback ["+rule.name+"]: "+(rule.error||"Fallback rule matched")+result);
}
