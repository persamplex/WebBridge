importScripts("accounts.js");
let socket, timer, reconnectTimer, attempt = 0, generation = 0;
const jobs = new Map();
const reasoningApplied=new Map();
// Tab-group presentation follows positively owned runtime records, never site URLs or names.
const managedTabKey=id=>"wb_managed_group_"+id; // Legacy visual membership, migration only.
const groupPlacement=new Set();
let managedGroupTimer=null,managedGroupRunning=false,managedGroupAgain=false;
const validGroupId=id=>Number.isInteger(id)&&id>=0;
function groupTabEligible(record,tab){
 return !!tab&&record===ownedTabs.get(tab.id)&&record.client===state.clientId&&!record.groupReleased&&
   !manualHeld(tab.id)&&!tab.pinned&&!tab.incognito&&
   (idleOrigin(tab.pendingUrl||tab.url)===record.origin||idleOrigin(tab.url)===record.origin&&!tab.pendingUrl);
}
async function releaseGroupPlacement(record){
 if(!record||record.groupReleased)return;
 record.groupReleased=true;
 delete record.group;
 await saveOwned(record);
 scheduleIdle();
}
async function reconcileManagedGroups(){
 if(!ownershipReady||!state.clientId)return;
 const client=state.clientId;
 const tabs=await chrome.tabs.query({});
 const keys=tabs.filter(t=>validGroupId(t.groupId)&&ownedTabs.has(t.id)&&!ownedTabs.get(t.id).group).map(t=>managedTabKey(t.id));
 const [session,legacy]=keys.length?await Promise.all([chrome.storage.session.get(keys),chrome.storage.local.get(keys)]):[{},{}];
 if(!ownershipReady||state.clientId!==client)return;
 const windows=new Map();
 for(const tab of tabs){
   const record=ownedTabs.get(tab.id);
   if(!record||record.client!==client||record.groupReleased||tab.incognito)continue;
   if(!record.group&&validGroupId(tab.groupId)){
     const prior=session[managedTabKey(tab.id)]||legacy[managedTabKey(tab.id)];
     // The old record is only a visual hint after current tab ownership is proved.
     if(prior?.group===tab.groupId&&prior.origin===record.origin&&groupTabEligible(record,tab)){
       record.group={id:tab.groupId,window:tab.windowId};await saveOwned(record);
     }
   }
   if(record.group&&(record.group.id!==tab.groupId||record.group.window!==tab.windowId)){
     if(!groupPlacement.has(tab.id))await releaseGroupPlacement(record);
     continue;
   }
   if(!groupTabEligible(record,tab))continue;
   if(!windows.has(tab.windowId))windows.set(tab.windowId,{groups:new Set(),ungrouped:[]});
   const row=windows.get(tab.windowId);
   if(record.group&&validGroupId(tab.groupId))row.groups.add(tab.groupId);
   else if(!validGroupId(tab.groupId))row.ungrouped.push(record);
 }
 for(const [windowId,row] of windows){
   if(!row.ungrouped.length||state.clientId!==client||!ownershipReady)continue;
   // Do not move any existing grouped tab, even between proven groups.
   let group=null;
   for(const id of [...row.groups].sort((a,b)=>a-b)){
     const found=await chrome.tabGroups.get(id).catch(()=>null);
     if(found?.windowId===windowId){group=id;break}
   }
   const batch=[];
   for(const record of row.ungrouped){
     const tab=await chrome.tabs.get(record.id).catch(()=>null);
     if(groupTabEligible(record,tab)&&tab.windowId===windowId&&!validGroupId(tab.groupId))batch.push(record);
   }
   if(!batch.length||state.clientId!==client||!ownershipReady)continue;
   const ids=batch.map(r=>r.id),create=group===null;
   for(const id of ids)groupPlacement.add(id);
   try{
     group=await chrome.tabs.group(create?{tabIds:ids,createProperties:{windowId}}:{tabIds:ids,groupId:group});
     if(create)await chrome.tabGroups.update(group,{title:"WebBridge",color:"cyan"}).catch(()=>{});
     for(const record of batch){
       const tab=await chrome.tabs.get(record.id).catch(()=>null);
       if(tab?.groupId===group&&tab.windowId===windowId&&record===ownedTabs.get(record.id)&&record.client===client&&!record.groupReleased){
         record.group={id:group,window:windowId};await saveOwned(record);
       }
     }
   }catch(e){console.debug("WebBridge tab group:",e.message)}
   finally{for(const id of ids)groupPlacement.delete(id)}
 }
}
function queueManagedGroups(){
 if(managedGroupRunning){managedGroupAgain=true;return}
 if(managedGroupTimer!==null)return;
 managedGroupTimer=setTimeout(async()=>{
   managedGroupTimer=null;managedGroupRunning=true;
   try{await reconcileManagedGroups()}catch(e){console.debug("WebBridge tab group:",e.message)}
   finally{managedGroupRunning=false;if(managedGroupAgain){managedGroupAgain=false;queueManagedGroups()}}
 },60);
}
chrome.runtime.onStartup.addListener(queueManagedGroups);
chrome.runtime.onInstalled.addListener(queueManagedGroups);
chrome.tabGroups.onRemoved.addListener(queueManagedGroups);
chrome.tabs.onDetached.addListener(id=>{
 const record=ownedTabs.get(id);
 if(record&&!groupPlacement.has(id))void releaseGroupPlacement(record).catch(()=>{});
});
const manualTabs=new Set(),manualBusy=new Set(),activityTokens=new Map();
const MANUAL_ERROR="manual_control: Tab released for manual control";
function manualHeld(id){return manualTabs.has(id)||ownedTabs.get(id)?.manual===true}
function groupReleased(id){return ownedTabs.get(id)?.groupReleased===true}
async function showTabControl(tabId,origin,manual=false){
 const token=crypto.randomUUID();activityTokens.set(tabId,token);
 await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},func:(origin,manual,token)=>{
   if(location.origin!==origin)return;
   const id="__wb_activity_indicator",key="__wbActivityIndicatorTimer";
   clearTimeout(globalThis[key]);document.getElementById(id)?.remove();
   const host=document.createElement("div");host.id=id;host.dataset.webbridgeUi="activity";host.dataset.activityToken=token;
   host.style.cssText="all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647;pointer-events:auto";
   const root=host.attachShadow({mode:"closed"}),badge=document.createElement("button");
   badge.type="button";badge.style.cssText="display:flex;align-items:center;gap:8px;background:#102637;color:"+(manual?"#ffdb98":"#a8f3e1")+";border:1px solid "+(manual?"#d6a64d":"#65e4c6")+";border-radius:20px;padding:8px 13px;font:600 12px system-ui;cursor:pointer;box-shadow:0 4px 18px #0005";
   badge.textContent=manual?"WebBridge · Manual control":"➤ WebBridge · Working";
   badge.title=manual?"Resume WebBridge automation":"Click to cancel this request and take manual control";
   badge.setAttribute("aria-label",badge.title);
   badge.addEventListener("click",async e=>{
     if(!e.isTrusted)return;e.preventDefault();e.stopImmediatePropagation();
     badge.disabled=true;
     try{const r=await chrome.runtime.sendMessage({type:"tab_control_click",token,manual});if(r?.error)throw Error(r.error)}
     catch(e){badge.title=e.message;badge.disabled=false}
   });
   root.append(badge);document.documentElement.append(host);
 },args:[origin,manual,token]});
}
async function hideTabControl(tabId,origin){
 const token=activityTokens.get(tabId);activityTokens.delete(tabId);
 await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},func:(origin,token)=>{
   const el=document.getElementById("__wb_activity_indicator");
   if(location.origin===origin&&el&&(!token||el.dataset.activityToken===token))el.remove();
 },args:[origin,token||null]}).catch(()=>{});
}
async function managedActivity(job,active){
 try{
   if(!job?.tab)return;
   if(manualHeld(job.tab)){if(!active&&!manualBusy.has(job.tab))await showTabControl(job.tab,job.origin,true);return}
   if(active){
     if(job.cancelled)return;
     await showTabControl(job.tab,job.origin);
   }else await hideTabControl(job.tab,job.origin);
 }catch(e){console.debug("WebBridge activity:",e.message)}
}
async function changeTabControl(sender,message){
 const id=sender.tab?.id;
 if(!Number.isInteger(id)||sender.frameId!==0||activityTokens.get(id)!==message.token||manualBusy.has(id))throw Error("Tab control changed");
 const tab=await chrome.tabs.get(id),origin=idleOrigin(tab.url);
 if(!origin||idleOrigin(sender.url)!==origin)throw Error("Tab changed");
 manualBusy.add(id);
 try{
   if(message.manual){
     if(!manualHeld(id))throw Error("Tab is not in manual control");
     if([...jobs.values()].some(j=>j.tab===id))throw Error("Cancellation still settling; try again");
     const record=ownedTabs.get(id);
     if(record){record.manual=false;await saveOwned(record)}
     manualTabs.delete(id);
     const all=await chrome.storage.session.get(null);
     for(const [key,value] of Object.entries(all))if(key.startsWith("conversation_")&&value===id)await touchConversation(key,id,origin);
     await chrome.tabs.sendMessage(id,{type:"agent_manual_control",enabled:false},{frameId:0}).catch(()=>{});
     await hideTabControl(id,origin);scheduleIdle(0);return {ok:true};
   }
   const active=[...jobs.entries()].filter(([,j])=>j.tab===id&&!j.cancelled);
   if(!active.length)throw Error("No running operation on this tab");
   manualTabs.add(id);
   for(const [rid,job] of active){
     job.manual=true;job.cancelled=true;
     job.streamWake?.();
     if(job.observationPending){job.observationPending.reject(Error(MANUAL_ERROR));job.observationPending=null}
     if(job.ws===socket&&socket?.readyState===WebSocket.OPEN&&!rid.startsWith("studio-workflow-")){
       socket.send(JSON.stringify({type:"rpc_error",id:rid,error:MANUAL_ERROR}));
       job.manualReported=true;
     }
   }
   // Stop extension interaction, not the website's own generation or login.
   await chrome.tabs.sendMessage(id,{type:"agent_manual_control",enabled:true},{frameId:0}).catch(()=>{});
   const record=ownedTabs.get(id);
   if(record){record.manual=true;await saveOwned(record)}
   await showTabControl(id,origin,true);
   return {ok:true};
 }finally{manualBusy.delete(id)}
}

let ttlSeconds=0,ttlSweeping=false,ttlPolicy=null;
function ttlFor(meta,key){
 if(!ttlPolicy)return ttlSeconds;
 if(meta?.modelId&&Object.hasOwn(ttlPolicy.models,meta.modelId))return ttlPolicy.models[meta.modelId];
 const profile=key.slice("conversation_".length,-37);
 return ttlPolicy.profiles[profile]??ttlPolicy.device;
}
function recoveryProtected(meta,now=Date.now()){return Object.values(meta?.recoveryLeases||{}).some(v=>Number.isFinite(v)&&v>now)}
function ttlDue(meta,key,now){
 // Readiness probes can resume only while the server checkpoint is alive.
 if(meta?.probeRetired===true&&Number.isFinite(meta.probeUntil))return true;
 if(recoveryProtected(meta,now))return false;
 if(Number.isFinite(meta?.probeUntil))return now>=Math.max(meta.probeUntil,meta.lease||0);
 const ttl=ttlFor(meta,key);
 const owner=ownedTabs.get(meta?.tab);
 // Old bindings can also have last:null after failing before chat starts.
 const last=Number.isFinite(meta?.last)?meta.last:(owner?.binding===key?owner.updated:null);
 return !!ttl&&Number.isFinite(last)&&now-last>=(meta.failed?Math.min(ttl,60):ttl)*1000&&now>=meta.lease;
}
const ttlClosing=new Set();
const ttlKey=k=>"ttl_meta_"+k;
const expiredKey=k=>"expired_"+k;
// A spare is owned by the extension until an atomic conversation allocation.
const idleTabs=new Map(),idleClaims=new Map(),idleRetry=new Map(),openingKeys=new Set(),openingOrigins=new Map(),idleCreating=new Map();
const idleStorageKey="wb_idle_owned_v2";
let idleEnabled=false,idleTargets=[],idleSweep=false,idleAgain=false,idleEpoch=0,idleTimer=null,idleRestored=false;
let idleStorageChain=Promise.resolve(),idlePreferred=null;
const IDLE_CLAIM_PROBE_MS=750;
const IDLE_REOPEN_GAP_MS=5*60*1000;
const IDLE_OPEN_GUARD="wb_idle_open_guard_v1";
// Remember the attempt before opening a background tab. A redirect, reload
// or stale ownership record cannot erase this browser-session budget.
async function idleOpenGuard(origin,reserve=false,release=false){
 const key=IDLE_OPEN_GUARD, client=state.clientId;
 if(!client)return false;
 const now=Date.now(), saved=(await chrome.storage.session.get(key))[key]||{};
 if(state.clientId!==client)return false;
 const originKey=client+"|"+origin, until=saved[originKey];
 if(!reserve&&!release)return !(Number.isFinite(until)&&until>now);
 const next=Object.fromEntries(Object.entries(saved).filter(([,v])=>Number.isFinite(v)&&v>now));
 if(release)delete next[originKey];
 else{
   if(Number.isFinite(until)&&until>now)return false;
   next[originKey]=now+IDLE_REOPEN_GAP_MS;
 }
 await chrome.storage.session.set({[key]:next});
 return true;
}
let idleOpenWrites=Promise.resolve();
function writeIdleOpenGuard(origin,release=false){
 const task=idleOpenWrites.catch(()=>{}).then(()=>idleOpenGuard(origin,!release,release));
 idleOpenWrites=task.catch(()=>{});
 return task;
}
function retainedIdleTab(origin){
 return [...ownedTabs.values()].some(r=>r.client===state.clientId&&r.origin===origin&&
   (r.role==="idle_protected"||r.idleUncertain===true||r.role==="discard"&&r.idle));
}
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
 }for(const [origin,entry] of idleTabs){const match=idleTargets.find(t=>idleOrigin(t.url)===origin&&idleTargetKey(t)===entry.targetKey);if(map.has(origin)&&match)map.set(origin,{...match,home_url:idleHome(match.home_url)})}
 if(idlePreferred){const [origin,profile]=idlePreferred;const match=idleTargets.find(t=>idleOrigin(t.url)===origin&&t.profile===profile&&idleHome(t.home_url)&&idleOrigin(t.home_url)===origin);if(match&&!idleTabs.has(origin)){map.delete(origin);return new Map([[origin,{...match,home_url:idleHome(match.home_url)}],...map])}}return map}
function persistIdle(){
 const records=[...idleTabs.values()].map(({id,home,resolvedHome,client,origin,targetKey,created,ready})=>({id,home,resolvedHome,client,origin,targetKey,created,ready:!!ready}));
 idleStorageChain=idleStorageChain.catch(()=>{}).then(async()=>{await chrome.storage.local.set({[idleStorageKey]:records});await chrome.storage.session.set({[idleStorageKey]:records})});
 return idleStorageChain;
}
function idleProtected(id){return studioTabs.has(id)||[...jobs.values()].some(j=>j.tab===id)}
function idleUnsafe(id){const record=ownedTabs.get(id);return record?.idleUncertain===true||record?.role==="idle_protected"}
async function safeDisposeIdle(entry){
 try{
  const tab=await chrome.tabs.get(entry.id),all=await chrome.storage.session.get(null);
  if(idleUnsafe(entry.id)||groupReleased(entry.id)||manualHeld(entry.id)||tab.active||tab.audible||tab.pinned||tab.incognito||idleProtected(entry.id)||all["studio_"+entry.id]||
    Object.entries(all).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===entry.id))return false;
  // Only close a still-owned page on its original URL, never a user's redirected tab.
  if(idleHome(tab.url)!==(entry.resolvedHome||entry.home)&&tab.url!=="about:blank"&&tab.url!==""&&(entry.ready||idleOrigin(tab.url)!==entry.origin))return false;
  const fresh=await chrome.tabs.get(entry.id);
  if(!fresh||idleUnsafe(entry.id)||groupReleased(entry.id)||manualHeld(entry.id)||fresh.active||fresh.audible||fresh.pinned||fresh.incognito||idleProtected(entry.id)||fresh.url!==tab.url||fresh.windowId!==tab.windowId||fresh.groupId!==tab.groupId)return false;
  await chrome.tabs.remove(entry.id);await forgetOwned(entry.id);return true;
 }catch{return false}
}
let idleRestorePromise=null;
async function restoreIdleOwnership(){
 if(idleRestored)return;
 if(idleRestorePromise)return idleRestorePromise;
 idleRestorePromise=(async()=>{
  if(state.status!=="connected")return;
  const all=await chrome.storage.session.get(null), durable=await chrome.storage.local.get([idleStorageKey,"wb_idle_preferred"]);
  if(!idlePreferred&&Array.isArray(durable.wb_idle_preferred))idlePreferred=durable.wb_idle_preferred;
  const stored=all[idleStorageKey]??[];
  const restoreSocket=socket,restoreEpoch=idleEpoch;
  for(const entry of stored.slice(0,32)){
   if(!Number.isInteger(entry.id)||entry.client!==state.clientId||idleHome(entry.home)!==entry.home||idleClaims.has(entry.id))continue;
   if(Object.entries(all).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===entry.id)||all["studio_"+entry.id])continue;
   const target=idleTargets.find(t=>idleTargetKey(t)===entry.targetKey&&idleOrigin(t.url)===entry.origin);
   const tab=await chrome.tabs.get(entry.id).catch(()=>null);
   if(!tab||!idleOwnedPage(entry,tab))continue;
   if(idleTabs.get(entry.origin)?.id===entry.id&&target)continue;
   if(!target||idleTabs.has(entry.origin)){
     if(ownedTabs.has(entry.id)&&idleTabs.get(entry.origin)?.id!==entry.id&&!await safeDisposeIdle(entry)){const record=ownedTabs.get(entry.id);if(record){record.role="discard";await saveOwned(record)}}
     continue;
   }
   idleTabs.set(entry.origin,{...entry,ready:false});
   // Revalidate after an extension restart, not during the normal claim path.
   try{
    if(!(await agentCall({tab:tab.id,ws:socket,cancelled:false,origin:entry.origin},"idle_ready",{...target,session:{...target.session,home_url:entry.resolvedHome||entry.home}})).ready)continue;
    if(socket!==restoreSocket||idleEpoch!==restoreEpoch||!idleEnabled||idleProtected(entry.id))return;
    const fresh=await chrome.tabs.get(entry.id).catch(()=>null);
    if(!fresh||fresh.active||fresh.url!==tab.url||!idleOwnedPage(entry,fresh)||socket!==restoreSocket||idleEpoch!==restoreEpoch)continue;
    const restored={...entry,ready:true,created:Date.now()};
    idleTabs.set(entry.origin,restored);await rememberOwned(entry.id,entry.origin,"idle",{idle:{...restored},idleUncertain:false});idlePreferred=[entry.origin,target.profile];idleReport("ready","restored",target.profile);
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
// Resource accounting is independent of visual tab grouping.
const resourceOwned=new Map(),resourceKey="wb_resource_owned_v1";
let resourceRestored=false,resourceRestore=null,resourceSave=Promise.resolve();
async function restoreResourceOwnership(){
 if(resourceRestored)return;
 if(resourceRestore)return resourceRestore;
 resourceRestore=(async()=>{
   const all=await chrome.storage.session.get(null),local=await chrome.storage.local.get(null),tabs=await chrome.tabs.query({});
   const records=all[resourceKey]||{};
   for(const tab of tabs){
     const id=tab.id,origin=idleOrigin(tab.pendingUrl||tab.url);
     const group=local[managedTabKey(id)]||all[managedTabKey(id)];
     const idle=(local[idleStorageKey]||[]).find(e=>e.id===id&&e.origin===origin);
     const binding=Object.entries(all).find(([k,v])=>k.startsWith("conversation_")&&v===id&&all[ttlKey(k)]?.origin===origin);
     if(origin&&(records[id]===origin||ownedTabs.get(id)?.origin===origin||binding||(all[idleStorageKey]||[]).some(e=>e.id===id&&e.origin===origin)))resourceOwned.set(id,origin);
   }
   resourceRestored=true;
 })();
 try{await resourceRestore}finally{resourceRestore=null}
}
function persistResources(){
 const records=Object.fromEntries(resourceOwned);
 resourceSave=resourceSave.catch(()=>{}).then(()=>chrome.storage.session.set({[resourceKey]:records}));
 return resourceSave;
}
async function popupManagedTabs(){
 const now=Date.now(),out=[];
 for(const tab of await chrome.tabs.query({})){
   const owner=ownedTabs.get(tab.id);
   if(!owner||owner.client!==state.clientId||tab.incognito||idleOrigin(tab.pendingUrl||tab.url)!==owner.origin)continue;
   const warm=[...idleTabs.values()].some(entry=>entry.id===tab.id),busy=[...jobs.values()].some(job=>job.tab===tab.id);
   const held=owner.role==="idle_protected"||owner.idleUncertain===true||groupReleased(tab.id)||manualHeld(tab.id)||tab.pinned||tab.audible||tab.active||studioTabs.has(tab.id)||owner.role==="profile"||owner.role==="studio"||owner.role==="manual_repair";
   const meta=owner.meta,ttl=meta?ttlFor(meta,owner.binding||""):0;
   const last=Number.isFinite(meta?.last)?meta.last:owner.updated;
   const holds=meta?Math.max(meta.lease||0,...Object.values(meta.recoveryLeases||{})):0;
   const expiry=meta?.probeRetired?now:Number.isFinite(meta?.probeUntil)?Math.max(meta.probeUntil,holds):
     ttl&&Number.isFinite(last)?Math.max(last+(meta.failed?Math.min(ttl,60):ttl)*1000,holds):null;
   out.push({id:tab.id,site:new URL(owner.origin).hostname,status:held?"protected":busy?"active":warm?"warm":"temporary",
     ageSeconds:Math.max(0,Math.floor((now-owner.created)/1000)),...(Number.isFinite(expiry)&&!held?{expiresInSeconds:Math.max(0,Math.ceil((expiry-now)/1000))}:{})});
 }
 return {ok:true,tabs:out};
}
async function managedTabCount(){
 await restoreResourceOwnership();
 const tabs=await chrome.tabs.query({}),byId=new Map(tabs.map(t=>[t.id,t]));
 let count=0;
 for(const [id,origin] of resourceOwned){
   const tab=byId.get(id);
   if(!tab){resourceOwned.delete(id);continue}
   const actual=idleOrigin(tab.url),pending=idleOrigin(tab.pendingUrl);
   if(actual===origin||pending===origin||(!actual&&tab.status==="loading"))count++;
 }
 return count;
}
let smartTabLimit=0,managedCreationChain=Promise.resolve();
async function createManagedTab(url,role="pending"){
 const task=managedCreationChain.catch(()=>{}).then(async()=>{
   await restoreResourceOwnership();
   if(smartTabLimit&&await managedTabCount()>=smartTabLimit)throw Error("Smart managed tab limit reached; request not submitted");
   const tab=await chrome.tabs.create({url,active:false});
   resourceOwned.set(tab.id,new URL(url).origin);
   await persistResources();
   try{await rememberOwned(tab.id,new URL(url).origin,role)}catch(e){
     try{const t=await chrome.tabs.get(tab.id);if(!t.active&&!t.pinned&&!t.audible&&idleOrigin(t.url||t.pendingUrl)===new URL(url).origin)await chrome.tabs.remove(tab.id)}catch{}
     throw e
   }
   return tab;
 });
 managedCreationChain=task.catch(()=>{});
 return task;
}
function idleSettings(message){
 if(message.ttl_policy){ttlPolicy=message.ttl_policy;void expireConversations().catch(()=>{})}
 if(Number.isInteger(message.smart_tab_limit)&&message.smart_tab_limit>=0&&message.smart_tab_limit<=200)smartTabLimit=message.smart_tab_limit;
 if(typeof message.idle_page!=="boolean")return;
 const targets=Array.isArray(message.idle_targets)?message.idle_targets:[];
 if(idleEnabled!==message.idle_page||JSON.stringify([...idleTargets].sort((a,b)=>idleTargetKey(a).localeCompare(idleTargetKey(b))))!==JSON.stringify([...targets].sort((a,b)=>idleTargetKey(a).localeCompare(idleTargetKey(b))))){idleEpoch++;idleRetry.clear();idleEnabled=message.idle_page;idleTargets=targets}
 scheduleIdle();
}
function idleBusy(origin){return accountLocks.has(origin)||[...jobs.values()].some(j=>j.recovering&&j.origin===origin)}
async function discardIdle(origin,entry){
 if(idleTabs.get(origin)!==entry)return;
 idleTabs.delete(origin);
 if(!await safeDisposeIdle(entry)){const record=ownedTabs.get(entry.id);if(record){record.role="discard";await saveOwned(record)}}await persistIdle();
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
 if(changed){void forgetOwned(id).catch(()=>{});void persistIdle().catch(()=>{});scheduleIdle(1000)}
}
function idleOwnedPage(entry,tab){
 if(!tab||ownedTabs.get(entry.id)?.role==="idle_protected"||groupReleased(entry.id)||manualHeld(entry.id)||tab.audible||tab.pinned||tab.incognito||idleProtected(entry.id))return false;
 const current=idleOrigin(tab.url),pending=idleOrigin(tab.pendingUrl);
 return current===entry.origin||pending===entry.origin||(!current&&tab.status==="loading");
}
function idleEligible(entry,tab){
 return idleOwnedPage(entry,tab)&&!tab.discarded&&idleHome(tab.url)===(entry.resolvedHome||entry.home);
}
async function maintainIdle(){
 if(idleSweep){idleAgain=true;return}
 idleSweep=true;
 try{
  const ws=socket,client=state.clientId;
  if(state.status!=="connected"||ws?.readyState!==WebSocket.OPEN||!ownershipReady)return;
  await restoreIdleOwnership();
  await sweepDiscardedOwned();
  const targets=idleTargetMap();
  if(!idleEnabled)idleReport("disabled");else if(!targets.size)idleReport("waiting","no_eligible_target");
  for(const [origin,entry] of idleTabs){
   if(idleCreating.has(origin))continue;
   const target=targets.get(origin);
   if(!target||entry.client!==client||entry.targetKey!==idleTargetKey(target)){await discardIdle(origin,entry);continue}
   const tab=await chrome.tabs.get(entry.id).catch(()=>null);
   if(!idleOwnedPage(entry,tab)){await discardIdle(origin,entry);continue}
   // A slow, temporarily busy or discarded page stays owned. Only explicit
   // removal, configuration change or loss of ownership permits replacement.
   if(entry.ready&&!idleEligible(entry,tab)){entry.ready=false;await persistIdle()}
  }
  for(const origin of idleRetry.keys())if(!targets.has(origin)||idleRetry.get(origin)<=Date.now())idleRetry.delete(origin);
  for(const [origin,target] of targets){
   if(!idleEnabled||socket!==ws||state.clientId!==client)break;
   if(idleCreating.has(origin)||[...idleClaims.values()].some(e=>e.origin===origin)||idleRetry.has(origin)||idleBusy(origin))continue;
   let entry=idleTabs.get(origin);
   if(entry?.ready)continue;
   const valid=()=>idleEnabled&&socket===ws&&state.clientId===client&&idleTargetKey(idleTargetMap().get(origin)||{})===idleTargetKey(target);
   const task=(async()=>{
    try{
     if(!valid()||idleBusy(origin))return;
     if(!await chrome.permissions.contains({origins:[origin+"/*"]})||!valid())return;
     if(!entry){
      if(retainedIdleTab(origin)||!await idleOpenGuard(origin)){idleReport("waiting","spare_retained_or_cooldown",target.profile);return}
      if(smartTabLimit&&await managedTabCount()>=smartTabLimit){idleReport("waiting","permission_busy_or_backoff",target.profile);idleRetry.set(origin,Date.now()+15000);return}
      if(!await writeIdleOpenGuard(origin)||!valid()||idleBusy(origin)||retainedIdleTab(origin))return;
      idleReport("creating","",target.profile);
      const tab=await createManagedTab(target.home_url,"idle");
      entry={id:tab.id,home:target.home_url,client,origin,targetKey:idleTargetKey(target),created:Date.now(),ready:false};
      idleTabs.set(origin,entry);await rememberOwned(entry.id,origin,"idle",{idle:entry});await persistIdle();
      idleReport("loading","",target.profile);
     }
     // Probe the same page in bounded slices. No timeout-driven tab deletion.
     const until=Date.now()+15000;
     let lastReason="loading";
     while(Date.now()<until&&valid()&&idleTabs.get(origin)===entry&&!idleBusy(origin)){
      const current=await chrome.tabs.get(entry.id).catch(()=>null);
      if(!idleOwnedPage(entry,current)){await discardIdle(origin,entry);return}
      if(!current.active&&!current.discarded&&idleOrigin(current.url)===origin){
       try{
        const resolved=idleHome(current.url);
        const probe=await agentCall({tab:entry.id,ws,cancelled:false,origin},"idle_ready",{...target,session:{...target.session,home_url:resolved}});
        if(probe.ready&&valid()&&idleTabs.get(origin)===entry){
          const checked=await chrome.tabs.get(entry.id).catch(()=>null);
          if(checked&&!checked.active&&checked.url===current.url&&idleOwnedPage(entry,checked)&&valid()&&idleTabs.get(origin)===entry){
            entry.resolvedHome=resolved;entry.ready=true;await rememberOwned(entry.id,origin,"idle",{idle:{...entry},idleUncertain:false});await persistIdle();idleReport("ready","",target.profile);return;
          }
        }
        lastReason=probe.reason||"composer_not_ready";
        if(idleUserEvidence(lastReason)){await protectIdleSpare(entry);idleReport("waiting",lastReason,target.profile);return}
       }catch{lastReason="agent_unavailable"}
      }
      idleReport("preparing",lastReason,target.profile);
      await pause(500);
     }
     if(valid()&&idleTabs.get(origin)===entry&&!entry.ready){idleReport("waiting",lastReason,target.profile);idleRetry.set(origin,Date.now()+5000)}
    }catch{idleReport("failed","create_or_storage_error",target.profile);idleRetry.set(origin,Date.now()+15000)}
   })();
   idleCreating.set(origin,task);
   void task.catch(()=>{}).finally(()=>{if(idleCreating.get(origin)===task)idleCreating.delete(origin);scheduleIdle(5000)});
  }
 }finally{idleSweep=false;if(idleAgain){idleAgain=false;scheduleIdle(250)}}
}
function idleUserEvidence(reason){
 return ["draft_present","existing_response","generation_active","private_active"].includes(reason);
}
async function protectIdleSpare(entry){
 // Preserve the actual page and durable ownership marker. Do not treat it as
 // an idle spare again, assign it to a conversation, or enqueue it for disposal.
 const record=ownedTabs.get(entry.id);
 if(record){record.role="idle_protected";record.idleUncertain=true;delete record.idle}
 if(idleTabs.get(entry.origin)===entry)idleTabs.delete(entry.origin);
 if(idleClaims.get(entry.id)===entry)idleClaims.delete(entry.id);
 if(record)await saveOwned(record).catch(()=>{});
 await persistIdle().catch(()=>{});
 scheduleIdle(1000);
}
async function retainUncertainSpare(entry,epoch,ws){
 if(idleClaims.get(entry.id)!==entry)return;
 const record=ownedTabs.get(entry.id);
 if(!record||socket!==ws||epoch!==idleEpoch||!idleEnabled||idleTabs.has(entry.origin)){
   await protectIdleSpare(entry);return;
 }
 idleClaims.delete(entry.id);
 entry.ready=false;
 record.role="idle";record.idleUncertain=true;record.idle={...entry};
 idleTabs.set(entry.origin,entry);
 idleRetry.set(entry.origin,Date.now()+5000);
 await saveOwned(record).catch(()=>{});
 await persistIdle().catch(()=>{});
 scheduleIdle(5000);
}
async function takeIdle(origin,home,args,ws,profile){
 await restoreIdleOwnership();
 if(!idleEnabled||idleBusy(origin)||!await chrome.permissions.contains({origins:[origin+"/*"]}))return null;
 const target=idleTargets.find(t=>t.profile===profile&&idleOrigin(t.url)===origin&&idleHome(t.home_url)===home);
 const entry=idleTabs.get(origin);
 if(!entry?.ready||!target||entry.client!==state.clientId||entry.home!==home||target.profile!==profile||entry.targetKey!==idleTargetKey(target)){idleReport("miss",!entry?"no_spare":!entry.ready?"preparing":!target?"ineligible_target":"identity_or_age",profile);return null}
 idleTabs.delete(origin);idleClaims.set(entry.id,entry);
 const epoch=idleEpoch;let success=false,protect=false,reason="composer_not_ready";
 try{
  await rememberOwned(entry.id,origin,"claim",{idle:{...entry}});
  await persistIdle();
  const tab=await chrome.tabs.get(entry.id);
  if(tab.active||manualHeld(entry.id)||groupReleased(entry.id)||tab.pinned||tab.audible||tab.incognito){protect=true;reason="tab_ineligible";return null}
  if(!idleEligible(entry,tab)||idleBusy(origin))return null;
  let probe;
  try{
   probe=await withBrowserTimeout(agentCall({tab:tab.id,ws,cancelled:false,origin},"idle_ready",
     {...target,session:{...target.session,home_url:entry.resolvedHome||entry.home}},false),
     IDLE_CLAIM_PROBE_MS,"Idle readiness verification timed out");
  }catch{reason="agent_unavailable";return null}
  if(probe?.ready!==true){reason=probe?.reason||"composer_not_ready";protect=idleUserEvidence(reason);return null}
  const fresh=await chrome.tabs.get(tab.id);
  if(fresh.active||manualHeld(entry.id)||groupReleased(entry.id)||fresh.pinned||fresh.audible||fresh.incognito){protect=true;reason="tab_ineligible";return null}
  if(idleClaims.get(tab.id)===entry&&idleEnabled&&socket===ws&&idleEpoch===epoch&&idleEligible(entry,fresh)&&
     fresh.url===tab.url&&fresh.windowId===tab.windowId&&fresh.groupId===tab.groupId&&!idleBusy(origin)){
    success=true;return fresh;
  }
 }catch{}finally{
  if(!success&&idleClaims.get(entry.id)===entry){
   if(protect)await protectIdleSpare(entry);
   else await retainUncertainSpare(entry,epoch,ws);
   idleReport("miss",reason,profile);
  }
 }
 return null;
}
function spareAvailableToAllocate(entry,tab,ws){
 return !!entry&&!!tab&&!tab.active&&socket===ws&&idleEnabled&&idleClaims.get(tab.id)===entry&&idleEligible(entry,tab)&&
   idleTargets.some(t=>idleOrigin(t.url)===entry.origin&&idleTargetKey(t)===entry.targetKey);
}
async function finishIdleClaim(id,committed=false){
 const allocated=idleClaims.get(id);
 if(idleClaims.delete(id)){
   await persistIdle();
   // Only a committed, clean allocation permits immediate replenishment.
   // Preserve the cooldown if a request never actually bound this spare.
   if(committed&&allocated?.committing)await writeIdleOpenGuard(allocated.origin,true).catch(()=>{});
 }
 scheduleIdle(0)
}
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
// Durable ownership: a random per-tab marker, never a bare Chrome tab ID.
// sessionStorage survives extension reloads; after a browser restart we recover
// only uniquely proven tabs, never adopt or close an arbitrary same-origin tab.
const ownedPrefix="wb_owned_tab_v2_",ownedMarker="__wb_tab_owner_v2",ownedExpiredPrefix="wb_expired_conversation_v2_";
const ownedTabs=new Map(),ownedWrites=new Map();
let ownershipRestore=null,ownershipReady=false,ownershipClient=null;
async function tabMarker(id,origin,token=null){
 try{
   const [r]=await chrome.scripting.executeScript({target:{tabId:id,frameIds:[0]},injectImmediately:true,args:[origin,ownedMarker,token],func:(origin,key,token)=>{
     if(location.origin!==origin)return null;
     try{if(token!==null)sessionStorage.setItem(key,token);return sessionStorage.getItem(key)}catch{return null}
   }});
   return r?.result||null;
 }catch{return null}
}
function saveOwned(record){
 const token=record.token,previous=ownedWrites.get(token)||Promise.resolve();
 const task=previous.catch(()=>{}).then(()=>chrome.storage.local.set({[ownedPrefix+token]:{...record}}));
 ownedWrites.set(token,task);return task;
}
async function rememberOwned(id,origin,role,extra={}){
 let record=ownedTabs.get(id);
 if(!record){
   record={id,origin,client:state.clientId,token:crypto.randomUUID(),created:Date.now()};
   ownedTabs.set(id,record);
 }
 if(record.origin!==origin||record.client!==state.clientId)return;
 Object.assign(record,{role,...extra,id,updated:Date.now()});
 await saveOwned(record);
 if(!record.group&&!record.groupReleased)queueManagedGroups();
 if(!record.stamped&&await tabMarker(id,origin,record.token)===record.token){
   if(ownedTabs.get(id)!==record)return;
   record.stamped=true;await saveOwned(record);
 }
 return record;
}
async function forgetOwned(id){
 const record=ownedTabs.get(id);if(!record)return;
 ownedTabs.delete(id);
 await (ownedWrites.get(record.token)||Promise.resolve()).catch(()=>{});
 await chrome.storage.local.remove(ownedPrefix+record.token);
 ownedWrites.delete(record.token);
}
async function persistConversationBinding(key){
 const all=await chrome.storage.session.get([key,ttlKey(key)]),id=all[key],meta=all[ttlKey(key)];
 if(Number.isInteger(id)&&meta?.tab===id&&meta.clientId===state.clientId)
   await rememberOwned(id,meta.origin,"conversation",{binding:key,meta});
}
async function persistConversationOwnership(){
 const all=await chrome.storage.session.get(null);
 for(const [key,id] of Object.entries(all)){
   if(!key.startsWith("conversation_")||!Number.isInteger(id))continue;
   const meta=all[ttlKey(key)];
   if(meta?.tab===id&&meta.clientId===state.clientId)
     await rememberOwned(id,meta.origin,"conversation",{binding:key,meta});
 }
}
const disposingOwned=new Set();
async function disposeOwned(record){
 const id=record.id;
 if(disposingOwned.has(id)||record!==ownedTabs.get(id)||idleUnsafe(id)||groupReleased(id)||manualHeld(id))return false;
 disposingOwned.add(id);
 try{return await disposeOwnedChecked(record)}
 finally{disposingOwned.delete(id)}
}
async function disposeOwnedChecked(record){
 // This function is called only for positively identified extension-owned tabs.
 const id=record.id,tab=await chrome.tabs.get(id).catch(()=>null);
 if(!tab){await forgetOwned(id);return true}
 const all=await chrome.storage.session.get(null);
 if(groupReleased(id)||recoveryProtected(record.meta)||manualHeld(id)||tab.active||tab.pinned||tab.audible||tab.incognito||tab.status==="loading"||idleProtected(id)||all["studio_"+id]||
    Object.entries(all).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===id))return false;
 if(idleOrigin(tab.url)!==record.origin){await forgetOwned(id);return false}
 if(await tabMarker(id,record.origin)!==record.token)return false;
 const [fresh,bindings]=await Promise.all([chrome.tabs.get(id).catch(()=>null),chrome.storage.session.get(null)]);
 if(bindings["studio_"+id]||Object.entries(bindings).some(([k,v])=>(k.startsWith("profile_")||k.startsWith("conversation_"))&&v===id))return false;
 if(!fresh||record!==ownedTabs.get(id)||idleUnsafe(id)||groupReleased(id)||recoveryProtected(record.meta)||manualHeld(id)||fresh.active||fresh.pinned||fresh.audible||fresh.incognito||fresh.status==="loading"||fresh.url!==tab.url||idleProtected(id)||fresh.windowId!==tab.windowId||fresh.groupId!==tab.groupId)return false;
 try{await chrome.tabs.remove(id);await forgetOwned(id);return true}catch{return false}
}
async function sweepDiscardedOwned(){
 for(const record of [...ownedTabs.values()]){
   if(record.client!==state.clientId||record.role!=="discard"||record.groupReleased)continue;
   await disposeOwned(record);
 }
}
async function persistExpired(key){
 if(!state.clientId)return;
 await chrome.storage.local.set({[ownedExpiredPrefix+state.clientId+":"+key]:Date.now()});
}
async function restoreConversationOwnership(){
 if(ownershipReady&&ownershipClient===state.clientId)return;
 if(ownershipRestore)return ownershipRestore;
 const client=state.clientId,ws=socket;
 if(!client)return;
 ownershipRestore=(async()=>{
   const all=await chrome.storage.session.get(null),local=await chrome.storage.local.get(null);
   const records=Object.entries(local).filter(([k,r])=>k.startsWith(ownedPrefix)&&r?.client===client&&r.token===k.slice(ownedPrefix.length));
   const tabs=await chrome.tabs.query({}),origins=new Set(records.map(([,r])=>r.origin));
   const markers=new Map();
   for(const tab of tabs){
     const origin=idleOrigin(tab.url);
     if(!origins.has(origin)||tab.incognito||!Number.isInteger(tab.id))continue;
     const marker=await tabMarker(tab.id,origin);
     if(marker){const list=markers.get(marker)||[];list.push(tab);markers.set(marker,list)}
   }
   if(socket!==ws||state.clientId!==client)return;
   const restoredIdle=[],recovered={};
   const expiredPrefix=ownedExpiredPrefix+client+":",obsolete=[];
   for(const [key,value] of Object.entries(local)){
     if(!key.startsWith(expiredPrefix))continue;
     if(!Number.isFinite(value)||Date.now()-value>86400000){obsolete.push(key);continue;}
     const binding=key.slice(expiredPrefix.length);
     if(binding.startsWith("conversation_")&&all[binding]===undefined){all[expiredKey(binding)]=value;recovered[expiredKey(binding)]=value;}
   }
   if(obsolete.length)await chrome.storage.local.remove(obsolete);

   for(const [,record] of records){
     const found=markers.get(record.token)||[];
     // Duplicated tabs may copy sessionStorage. Ambiguous ownership is never
     // sufficient authority for automatic closure or reuse.
     if(found.length!==1)continue;
     const tab=found[0];if(idleOrigin(tab.url)!==record.origin)continue;
     if(ownedTabs.has(tab.id)&&ownedTabs.get(tab.id).token!==record.token)continue;
     record.id=tab.id;ownedTabs.set(tab.id,record);resourceOwned.set(tab.id,record.origin);
     if(record.manual){manualTabs.add(tab.id);await showTabControl(tab.id,record.origin,true).catch(()=>{})}
     if(record.role==="conversation"&&record.binding?.startsWith("conversation_")&&record.meta){
       if(all[record.binding]!==undefined&&all[record.binding]!==tab.id){record.role="discard";await saveOwned(record);continue;}
       if(all[expiredKey(record.binding)]&&!recoveryProtected(record.meta)){record.role="discard";await saveOwned(record);continue}
       const meta={...record.meta,tab:tab.id,clientId:client};
       recovered[record.binding]=tab.id;recovered[ttlKey(record.binding)]=meta;record.meta=meta;
     }else if(record.role==="profile"&&record.binding?.startsWith("profile_")){
       if(all[record.binding]===undefined||all[record.binding]===tab.id)recovered[record.binding]=tab.id;
     }else if(record.role==="studio"){
       // Retain ownership but leave user-visible Studio launch under user control.
     }else if(record.role==="idle"&&record.idle){
       restoredIdle.push({...record.idle,id:tab.id,ready:false});
     }else if(["pending","claim","health","discard"].includes(record.role)){
       if(!idleProtected(tab.id)&&!Object.values(all).includes(tab.id)){record.role="discard";await saveOwned(record)}
     }
     await saveOwned(record);
   }
   // Migrate only bindings already authenticated by this browser session.
   if(Object.keys(recovered).length)await chrome.storage.session.set(recovered);
   await persistConversationOwnership();
   const sessionIdle=all[idleStorageKey]||[];
   for(const entry of sessionIdle){
     if(entry.client!==client||restoredIdle.some(e=>e.id===entry.id)||ownedTabs.has(entry.id))continue;
     const tab=await chrome.tabs.get(entry.id).catch(()=>null);
     if(tab&&idleOrigin(tab.url)===entry.origin&&idleOwnedPage(entry,tab)){
       await rememberOwned(entry.id,entry.origin,"idle",{idle:entry});
       restoredIdle.push({...entry,ready:false});
     }
   }
   // Update both stores only with proven spares; old unmarked tabs are untouched.
   const byId=new Map(restoredIdle.map(e=>[e.id,e]));
   for(const entry of idleTabs.values())if(entry.client===client&&ownedTabs.has(entry.id))byId.set(entry.id,entry);
   const idle=[...byId.values()];
   await chrome.storage.session.set({[idleStorageKey]:idle});
   await chrome.storage.local.set({[idleStorageKey]:idle});
   ownershipClient=client;ownershipReady=true;queueManagedGroups();
   await sweepDiscardedOwned();
 })();
 try{await ownershipRestore}finally{ownershipRestore=null}
}
function repairProbeDeadline(remaining,now=Date.now()){
 return Number.isSafeInteger(remaining)&&remaining>=1&&remaining<=1800000?now+remaining:null;
}
async function touchConversation(key,tab,origin,lease=0,failed=false,modelId=null,pending=false,persist=true,recoveryToken=null,recoveryUntil=0,probeRemaining=null){
 if(!key.startsWith("conversation_")||isIdleOwned(tab))return;
 const all=await chrome.storage.session.get([key,ttlKey(key)]),old=all[ttlKey(key)];
 if(all[key]!==tab)return;
 const recoveryLeases=Object.fromEntries(Object.entries(old?.recoveryLeases||{}).filter(([,v])=>Number.isFinite(v)&&v>Date.now()));
 if(recoveryToken){if(recoveryUntil>Date.now())recoveryLeases[recoveryToken]=recoveryUntil;else delete recoveryLeases[recoveryToken]}
 await chrome.storage.session.set({[ttlKey(key)]:{tab,origin,clientId:state.clientId,last:pending&&Number.isFinite(old?.last)?old.last:Date.now(),lease:Date.now()+lease,failed,modelId:modelId??old?.modelId??null,recoveryLeases,probeUntil:old?.probeUntil??repairProbeDeadline(probeRemaining),probeRetired:old?.probeRetired===true}});
 if(persist)await persistConversationBinding(key);
 else void persistConversationBinding(key).catch(()=>{});
}
const ttlReports=new Map();
function ttlReport(id,reason){
 const key=id+":"+reason,now=Date.now();
 if(now-(ttlReports.get(key)||0)<60000)return;
 ttlReports.set(key,now);
 if(ttlReports.size>500)ttlReports.delete(ttlReports.keys().next().value);
 if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:"ttl_status",reason}));
}
async function retireRepairProbe(key,origin){
 const mk=ttlKey(key),all=await chrome.storage.session.get([key,mk]);
 const id=all[key],meta=all[mk],owner=ownedTabs.get(id);
 if(!Number.isInteger(id)||meta?.tab!==id||meta.clientId!==state.clientId||meta.origin!==origin||
    !Number.isFinite(meta.probeUntil)||owner?.binding!==key||owner.role!=="conversation"||owner.origin!==origin||
    owner.client!==state.clientId||manualHeld(id)||openingKeys.has(key)||idleProtected(id)||accountLocks.has(origin)||ttlClosing.has(id))return false;
 const fresh=await chrome.storage.session.get([key,mk]);
 if(fresh[key]!==id||fresh[mk]?.probeUntil!==meta.probeUntil)return false;
 await chrome.storage.session.set({[mk]:{...fresh[mk],probeRetired:true}});
 await persistConversationBinding(key);
 void expireConversations().catch(()=>{});
 return true;
}
async function expireConversations(){
 if(ttlSweeping||state.status!=="connected"||!state.clientId||!ownershipReady)return;
 ttlSweeping=true;
 try{
   const all=await chrome.storage.session.get(null),now=Date.now();
   const durable=await chrome.storage.local.get(idleStorageKey);
   const stored=durable[idleStorageKey]||[];
   const tombstones=Object.entries(all).filter(([k,v])=>k.startsWith("expired_conversation_")).sort((a,b)=>b[1]-a[1]);
   const old=tombstones.filter((x,i)=>i>=500||now-x[1]>86400000).map(x=>x[0]);
   if(old.length)await chrome.storage.session.remove(old);

   for(const [metaKey,meta] of Object.entries(all)){
     if(!metaKey.startsWith("ttl_meta_conversation_")||meta?.clientId!==state.clientId||!ttlDue(meta,metaKey.slice("ttl_meta_".length),now))continue;
     const key=metaKey.slice("ttl_meta_".length),id=meta.tab;
     if(all[key]!==id){
       const fresh=await chrome.storage.session.get([key,metaKey]);
       if(fresh[key]!==id&&fresh[metaKey]?.tab===id&&fresh[metaKey]?.clientId===meta.clientId){
         await chrome.storage.session.remove(metaKey);
         // Only remove orphan metadata. Do not close or rebind either tab.
         const owner=ownedTabs.get(id);
         if(owner?.binding===key&&owner.role==="conversation"&&!owner.manual&&!manualHeld(id)){
           if(!recoveryProtected(owner.meta)){delete owner.binding;delete owner.meta;owner.role="discard";await saveOwned(owner)}
         }
         ttlReport(id,"binding_reconciled");
       }
       continue;
     }
     if(manualHeld(id)||groupReleased(id))continue;
     const blocked=isIdleOwned(id,stored)?"idle_owned":studioTabs.has(id)?"studio":openingKeys.has(key)||accountLocks.has(meta.origin)||[...jobs.values()].some(j=>j.tab===id)?"busy":null; if(blocked){ttlReport(id,blocked);continue}
     ttlClosing.add(id);
     try{
       const tab=await chrome.tabs.get(id),fresh=await chrome.storage.session.get([key,metaKey,"studio_"+id]);
       const protectedReason=tab.active?"active":tab.audible?"audible":tab.pinned?"pinned":tab.status==="loading"?"loading":fresh["studio_"+id]?"studio":null; if(protectedReason){ttlReport(id,protectedReason);continue}
       if(isIdleOwned(id,stored)||tab.active||tab.audible||tab.pinned||tab.incognito||tab.status==="loading"||fresh["studio_"+id]||new URL(tab.url).origin!==meta.origin||fresh[key]!==id||!ttlDue(fresh[metaKey],key,Date.now())||openingKeys.has(key)||[...jobs.values()].some(j=>j.tab===id))continue;
       const owner=ownedTabs.get(id);
       if(!owner||owner.binding!==key||owner.manual||await tabMarker(id,meta.origin)!==owner.token)continue;
       const finalTab=await chrome.tabs.get(id);
       if(manualHeld(id)||groupReleased(id)||finalTab.active||finalTab.audible||finalTab.pinned||finalTab.incognito||finalTab.status==="loading"||finalTab.url!==tab.url||finalTab.windowId!==tab.windowId||finalTab.groupId!==tab.groupId||idleProtected(id)||openingKeys.has(key)||!ttlDue(fresh[metaKey],key,Date.now()))continue;
       await chrome.storage.session.set({[expiredKey(key)]:Date.now()});
       try{await chrome.tabs.remove(id)}catch(e){await chrome.storage.session.remove(expiredKey(key));throw e}
       await persistExpired(key);await chrome.storage.session.remove([key,metaKey]);await forgetOwned(id);
       if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:"tab_expired",reason:meta.failed?"failed_conversation":"ttl"}));
     }catch{ttlReport(id,"close_failed")}finally{ttlClosing.delete(id)}
   }
 }finally{ttlSweeping=false}
}
setInterval(()=>{void expireConversations().catch(()=>{})},1000);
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
  idleEpoch++;idleEnabled=false;idleTargets=[];idleRestored=false;ownershipReady=false;
  for(const job of jobs.values()){job.cancelled=true;if(job.tab)chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{})}
  generation++;
  clearInterval(timer);clearInterval(pingTimer);pingFlight=null; clearTimeout(reconnectTimer); reconnectTimer = undefined;
  for(const p of studioPending.values()){clearTimeout(p.timer);p.reject(Error("Connection changed"))}studioPending.clear();
  if (socket) { void connectionLog("local_stop");const old = socket; socket = undefined; old.close(); }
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
// Keep a small diagnostic journal through offline periods and extension reloads.
const connectionLogKey="wb_connection_diagnostics_v1";
let connectionLogChain=Promise.resolve(),lastPongAt=0,lastAckAt=0,lastHeartbeatAt=0,lastDiagnosticAt=0;
function connectionLog(event,fields={}){
 const row={event,at:Date.now(),version:chrome.runtime.getManifest().version,jobs:jobs.size,...fields};
 connectionLogChain=connectionLogChain.catch(()=>{}).then(async()=>{
   const stored=(await storage.get(connectionLogKey))[connectionLogKey]||[];
   await storage.set({[connectionLogKey]:[...stored,row].slice(-60)});
 });
 return connectionLogChain;
}
function flushConnectionLog(ws){
 connectionLogChain=connectionLogChain.catch(()=>{}).then(async()=>{
   if(socket!==ws||ws.readyState!==WebSocket.OPEN||!state.latestVersion||Number(state.latestVersion.split(".")[2])<40)return;
   const rows=(await storage.get(connectionLogKey))[connectionLogKey]||[];
   if(!rows.length)return;
   ws.send(JSON.stringify({type:"connection_diagnostics",entries:rows.slice(0,30)}));
   await storage.set({[connectionLogKey]:rows.slice(30)});
 });
 return connectionLogChain;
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
  void connectionLog("connect",{attempt});
  report("connecting", {error: "", clientName: "", tabCount: 0});
  ws.onopen = () => {
    if (socket !== ws) return;
    void connectionLog("open");
    ws.send(JSON.stringify({type:"auth", key, extension_version:chrome.runtime.getManifest().version, browser_version:navigator.userAgent}));
  };
  ws.onmessage = async (event) => {
    if (socket !== ws) return;
    let message;
    try { message = JSON.parse(event.data); } catch { ws.close(1000); return; }
    if(message.type==="pong"&&pingFlight?.nonce===message.nonce){
      lastPongAt=Date.now();report(state.status,{pingMs:Math.round(performance.now()-pingFlight.start)});pingFlight=null;return;
    }
    if(message.type==="studio_result"){
      const p=studioPending.get(message.id);if(p){studioPending.delete(message.id);clearTimeout(p.timer);message.error?p.reject(Error(message.error)):p.resolve(message.result)}return;
    }
    if(message.type==="idle_settings"){applyTTL(message.tab_ttl_seconds);idleSettings(message);return;}
    if(message.type==="client_settings"||message.type==="heartbeat_ack"){if(message.type==="heartbeat_ack")lastAckAt=Date.now();if(typeof message.extension_version==="string")state.latestVersion=message.extension_version;applyTTL(message.tab_ttl_seconds);idleSettings(message);void expireConversations().catch(()=>{});return;}
    if (message.type === "rpc") { try{await restoreConversationOwnership();if(socket===ws&&ownershipReady)void rpc(ws,message);else if(socket===ws)ws.send(JSON.stringify({type:"rpc_error",id:message.id,error:"Tab ownership reconciliation in progress"}))}catch{if(socket===ws)ws.send(JSON.stringify({type:"rpc_error",id:message.id,error:"Tab ownership reconciliation failed"}))} return; }
    if(message.type==="rpc_evidence_ack"){
      const job=jobs.get(message.id),pending=job?.evidencePending;
      if(job?.ws===ws&&pending?.id===message.sequence){message.ok?pending.resolve():pending.reject(Error("Recovery evidence commit failed"))}
      return;
    }
    if(message.type==="rpc_recovery_decision"){
      const job=jobs.get(message.id),pending=job?.observationPending;
      if(job?.ws===ws&&pending&&pending.sequence===message.sequence){job.observationPending=null;pending.resolve(message.decision)}
      return;
    }
    if (message.type === "rpc_cancel") { const job=jobs.get(message.id); if(job){
      job.cancelled=true;job.cancelReason="server_cancelled";
      if(job.observationPending){job.observationPending.reject(Error("Operation cancelled"));job.observationPending=null}
      if(job.tab)chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{});
      if(message.stop_generation&&!job.manual&&!manualHeld(job.tab)&&job.submitted&&job.chatArgs)job.stopTask=(async()=>{
        try{const tab=await chrome.tabs.get(job.tab);if(new URL(tab.url).origin===job.origin)await chrome.tabs.sendMessage(job.tab,{type:"agent_stop_generation",args:job.chatArgs},{frameId:0})}catch{}
      })();
    } return; }
    if (message.type === "auth_ok") {
      lastPongAt=lastAckAt=lastHeartbeatAt=Date.now();void connectionLog("auth");void flushConnectionLog(ws);
      ttlPolicy=null;applyTTL(message.tab_ttl_seconds);
      for(const tab of await chrome.tabs.query({active:true}))previouslyActive.set(tab.windowId,tab.id);
      attempt = 0;
      idleLastReports.clear();idleLastProbeAt.clear();report("connected", {clientName: message.client_name,clientId:message.client_id,pingMs:null,latestVersion:message.extension_version||null});idleSettings(message);void flushConnectionLog(ws);
      const ping=()=>{if(socket!==ws||ws.readyState!==WebSocket.OPEN)return;if(pingFlight){if(performance.now()-pingFlight.start<30000)return;void connectionLog("ping_timeout",{gap_ms:Math.round(performance.now()-pingFlight.start),ack_age_ms:Date.now()-lastAckAt});report("connecting",{pingMs:null,error:"Heartbeat timed out; reconnecting"});ws.close(4000,"Heartbeat timeout");return;}const nonce=crypto.randomUUID();pingFlight={nonce,start:performance.now()};ws.send(JSON.stringify({type:"ping",nonce}))};
      clearInterval(pingTimer);pingTimer=setInterval(ping,5000);ping();
      const heartbeat = async () => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        const managed = await managedTabCount();
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        report("connected", {tabCount: managed});
        ws.send(JSON.stringify({type:"heartbeat",tab_count:managed}));
        const now=Date.now(),gap=now-lastHeartbeatAt;lastHeartbeatAt=now;
        if(gap>25000||now-lastDiagnosticAt>=60000){
          lastDiagnosticAt=now;void connectionLog("heartbeat",{tabs:managed,gap_ms:gap,pong_age_ms:now-lastPongAt,ack_age_ms:now-lastAckAt,rtt_ms:state.pingMs??-1});void flushConnectionLog(ws);
        }
        void expireConversations().catch(()=>{});void sweepDiscardedOwned().catch(()=>{});
      };
      clearInterval(timer);
      timer = setInterval(()=>void heartbeat().catch(()=>connectionLog("heartbeat_error")), 15000);
      void heartbeat().catch(()=>connectionLog("heartbeat_error"));
      try{await restoreConversationOwnership();if(socket===ws)scheduleIdle(0)}catch(e){void connectionLog("ownership_restore_error",{message:String(e.message||e).slice(0,120)})}
      void drainLaunches();
    }
  };
  ws.onclose = async (event) => {
    if (socket !== ws) return;
    void connectionLog("close",{code:event.code,clean:event.wasClean,pong_age_ms:Date.now()-lastPongAt,ack_age_ms:Date.now()-lastAckAt});
    socket = undefined;idleEpoch++;idleEnabled=false;idleTargets=[];idleRestored=false;ownershipReady=false;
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
    void connectionLog("reconnect",{attempt,delay_ms:Math.round(delay)});
    reconnectTimer = setTimeout(() => { reconnectTimer = undefined; connect(); }, delay);
  };
  ws.onerror = () => { if (socket === ws){void connectionLog("error");report("connecting", {error:"Connection interrupted"});} };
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
    if(message.type==="tab_control_click"){changeTabControl(sender,message).then(reply,e=>reply({error:e.message}));return true;}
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
    if (message.type === "popup_managed_tabs") {
      if(sender.url!==chrome.runtime.getURL("popup.html"))return {ok:false,tabs:[]};
      return await popupManagedTabs();
    }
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
      const tab=await chrome.tabs.create({url:u.href,active:true});await rememberOwned(tab.id,u.origin,"studio");await waitForTab(tab.id);await launchStudio(tab.id);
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

const siteHealthJobs=new Map();
async function freshSiteHealth(ws,m,origin){
 const started=Date.now(),config=m.args.fallback?.site_health||{};
 const home=new URL(m.args.session?.home_url||m.url);
 if(home.origin!==origin||home.username||home.password)throw Error("Invalid health-check URL");
 if(!await chrome.permissions.contains({origins:[origin+"/*"]}))return {status:"unavailable",reason:"permission_missing",elements:{},elapsed_ms:0};
 if(siteHealthJobs.has(origin)||accountLocks.has(origin)||openingOrigins.has(origin)||[...jobs.values()].some(j=>j.origin===origin))return {status:"deferred",reason:"site_busy",elements:{},elapsed_ms:0};
 const job={tab:null,ws,cancelled:false,origin,healthProbe:true,userTouched:false};
 siteHealthJobs.set(origin,job);jobs.set(m.id,job);
 let probe=null,tab=null,last={ready:false,reason:"loading",elements:{}};
 try{
   if(smartTabLimit&& await managedTabCount()>=smartTabLimit)return {status:"deferred",reason:"resource_limit",elements:{},elapsed_ms:0};
   tab=await createManagedTab(home.href,"health");
   job.tab=tab.id;
   const until=started+Math.max(5000,Math.min(120000,(config.timeout_seconds||30)*1000));
   while(Date.now()<until){
     if(job.cancelled||socket!==ws)return {status:"deferred",reason:"preempted",elements:{},elapsed_ms:Date.now()-started};
     const current=await chrome.tabs.get(tab.id).catch(()=>null);
     if(!current)return {status:"unavailable",reason:"tab_closed",elements:{},elapsed_ms:Date.now()-started};
     if(current.active||current.pinned||current.audible||studioTabs.has(tab.id))return {status:"deferred",reason:"user_took_tab",elements:{},elapsed_ms:Date.now()-started};
     if(accountLocks.has(origin)||openingOrigins.has(origin)||[...jobs.values()].some(j=>j!==job&&!j.healthProbe&&j.origin===origin))return {status:"deferred",reason:"site_busy",elements:{},elapsed_ms:Date.now()-started};
     if(idleOrigin(current.url)===origin){
       try{probe=await agentCall(job,"site_health",{...m.args,session:{...m.args.session,home_url:current.url},session_probe:true});last=probe;
         if(probe.ready||["fatal_indicator","invalid_selector"].includes(probe.reason))break;
       }catch(e){if(job.cancelled||socket!==ws)return {status:"deferred",reason:"preempted",elements:{},elapsed_ms:Date.now()-started};last={ready:false,reason:"agent_unavailable",elements:{}}}
     }else if(current.status==="complete"&&current.url&&current.url!=="about:blank"){last={ready:false,reason:"outside_origin",elements:{}};break}
     await pause(300);
   }
   return {status:last.ready?"ready":"failed",reason:last.reason,elements:last.elements,indicator:last.indicator,observed:last.observed||{},elapsed_ms:Date.now()-started};
 }finally{
   if(siteHealthJobs.get(origin)===job)siteHealthJobs.delete(origin);
   jobs.delete(m.id);
   const record=tab&&ownedTabs.get(tab.id);
   if(record?.role==="health"&&!job.userTouched){
     record.role="discard";await saveOwned(record);
     await disposeOwned(record).catch(()=>{});
   }
 }
}
function protectViewedActivationProbe(job,id){
 job.userTouched=true;
 job.cancelled=true;
 job.cancelReason="repair_tab_viewed";
 job.streamWake?.();
 // Also stop already-dispatched composer/DOM commands in the page agent.
 // Do not stop or retry any provider-side generation that may have started.
 void chrome.tabs.sendMessage(id,{type:"agent_manual_control",enabled:true},{frameId:0}).catch(()=>{});
 const record=ownedTabs.get(id);
 if(record){record.role="manual_repair";void saveOwned(record).catch(()=>{})}
}
const verifiedModelMenus=new Map();
async function settleRecordedModel(job,args,guard,phase=()=>{},discover=false){
 if(!discover)verifiedModelMenus.delete(job.tab);
 const fail=reason=>({status:"failed",reason});
     const steps=args.activation_steps;
     const observation=crypto.randomUUID();
     const inspect=async phase=>{await guard();const state=await agentCall(job,"activation_repair_probe",{...args,activation_phase:phase,activation_observation:observation});await guard();return state};
     const awaitState=async(phase,satisfied=state=>!!state)=>{
       for(let i=0;i<16;i++){const state=await inspect(phase);if(satisfied(state))return state;await pause(150)}
       return null;
     };
     phase("find_menu");
     const closed=await awaitState("closed");
     if(!closed?.target)return fail("unique_model_menu_not_found");
     if(discover)return {status:"observed",candidate:closed.target};
     const opener=steps[0];
     if(opener.target?.selectors?.length!==1||opener.target.selectors[0]!==closed.target.selectors[0]||opener.click_x!=null||opener.click_y!=null)return fail("verified_model_menu_changed");
     const act=async step=>{await guard();await runWorkflow(job,{...args,steps:[step],value:"",action:"activate_model",reasoning_preset:false,recovery_workflow:true});await guard()};
     phase("open_menu");
     await act(opener);
     phase("find_option");
     const initial=await awaitState("open",state=>state?.option===true);
     if(!initial)return fail("recorded_model_option_not_found");
     if(args.activation_repair==="observe_option")
       return {status:"observed",reason:initial.selected?"exact_option_already_selected":"exact_option_found"};
     let lastObservation=null;
     const inspectSelected=async()=>{const state=await inspect("selected");if(state?.observation)lastObservation=state.observation;return state};
     const selectionFailure=()=>fail(({identity_unverified:"recorded_model_option_identity_unverified",
       conflicting_selection:"conflicting_model_selection",option_not_selected:"recorded_model_option_not_selected"})[lastObservation]||
       "recorded_model_selection_not_verified");
     if(!initial.selected){
       phase("choose_option");
       if(args.activation_strategy==="structured_option"){
         const selected=await inspect("click_observed_option");
         if(selected?.clicked!==true)return fail("recorded_model_option_identity_unverified");
       }else await act(steps[1]); // never repeat an option click
       phase("check_selection");
       let settled=null;
       for(let i=0;i<16&&!settled;i++){
         if((await inspectSelected())?.selected)settled="open_selected";
         else if((await inspect("closed"))?.target)settled="closed";
         else await pause(150);
       }
       if(!settled)return selectionFailure();
       if(settled==="closed"){
         await act(opener);
         for(let i=0;i<16;i++){
           if((await inspectSelected())?.selected){settled="reopened_selected";break}
           await pause(150);
         }
         if(settled!=="reopened_selected")return selectionFailure();
       }
     }
     phase("check_selection");
     await act(opener);
     if(!await awaitState("closed"))return fail("model_menu_did_not_close");
     // Independent readback on a fresh opening: do not trust a single
     // optimistic selected render. Reopen only after explicitly proving closed.
     await act(opener);
     let stable=0;
     for(let i=0;i<16&&stable<3;i++){
       stable=(await inspectSelected())?.selected?stable+1:0;
       if(stable<3)await pause(250);
     }
     if(stable!==3)return selectionFailure();
     await act(opener);
     if(!await awaitState("closed"))return fail("model_menu_did_not_close");
     if(!await awaitState("closed_proof",state=>state?.closedProof===true))
       return fail("recorded_model_closed_identity_unverified");
     while(verifiedModelMenus.size>=32)verifiedModelMenus.delete(verifiedModelMenus.keys().next().value);
     verifiedModelMenus.set(job.tab,{conversationKey:job.conversationKey,attempt:args.activation_attempt,until:Date.now()+60000,
       activation_observation:observation,activation_steps:steps,activation_strategy:args.activation_strategy});
 return {status:"completed",steps:2,verified:true,already_selected:initial.selected===true,...(args.activation_attempt?{activation_attempt:args.activation_attempt}:{})};
}
async function ruleHealthProbe(ws,m,origin){
 const args=m.args,actions=args.repair_actions||[],feedback=args.repair_feedback_probe===true,workflowAction=a=>typeof a==="string"&&/^run_workflow:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(a),withWorkflow=Array.isArray(actions)&&actions.some(workflowAction),sessionOnly=args.session_only===true||!withWorkflow&&actions.includes("reset_site_data");
 if(feedback&&(sessionOnly||!Array.isArray(actions)||actions.some(a=>!["reload","home","reopen"].includes(a)&&
     !(workflowAction(a)&&args.recovery_workflows?.[a]?.dom_generated===true))))throw Error("Unsupported isolated repair action");
 if(withWorkflow&&sessionOnly)throw Error("Workflow recovery requires verification in the same tab");
 if((args.observation_only===true||args.repair_inspect===true)&&(actions.length||sessionOnly))throw Error("Observation cannot run recovery actions");
 const home=new URL(args.session?.home_url||m.url);
 if(home.origin!==origin||home.username||home.password||!Array.isArray(actions)||actions.some(x=>!["reload","home","hard_reload","clear_cache","reopen","wait","reset_site_data"].includes(x)&&!workflowAction(x)))throw Error("Invalid rule probe");
 if(!await chrome.permissions.contains({origins:[origin+"/*"]}))return {status:"deferred",reason:"permission_missing"};
 const manual=()=>[...manualTabs].some(id=>ownedTabs.get(id)?.origin===origin);
 if(manual()||accountLocks.has(origin)||openingOrigins.has(origin)||siteHealthJobs.has(origin)||[...jobs.values()].some(j=>j.origin===origin))return {status:"deferred",reason:"site_busy_or_manual"};
 if(smartTabLimit&&await managedTabCount()>=smartTabLimit)return {status:"deferred",reason:"resource_limit"};
 const job={tab:null,ws,cancelled:false,origin,healthProbe:true,userTouched:false,recovering:!feedback,ruleRecovery:!feedback,activationProbe:feedback||args.activation_repair!==undefined,streamId:m.id};
 siteHealthJobs.set(origin,job);jobs.set(m.id,job);
 let tab,resetStarted=false,resetCompleted=false,keepTab=false;
 const completedActions=[];let currentAction=null,workflowStarted=false,workflowExecuted=false;
 let activationStage="open_tab",streamEvents=0;
 const activationTrace=()=>feedback||args.activation_repair!==undefined?{activation_stage:activationStage,
   send_boundary:job.submitted?"confirmed":job.submissionAttempted?"uncertain":"not_attempted",
   stream_seen:streamEvents>0}:{};
 const activationFailure=reason=>({status:"failed",reason,...activationTrace()});
 const guard=async()=>{
   checkJob(job);
   const t=await chrome.tabs.get(job.tab);
   if(job.activationProbe&&t.active){protectViewedActivationProbe(job,t.id);throw Error("repair_tab_viewed")}
   if(manual()||t.pinned||t.audible||studioTabs.has(t.id)||idleOrigin(t.url)!==origin||accountLocks.has(origin))throw Error("Probe deferred: tab or account in use");
 };
 try{
   tab=await createManagedTab(home.href,"health");job.tab=tab.id;await waitForTab(tab.id);await managedActivity(job,true);
   await guard();
   for(const action of actions){
     currentAction=action;await guard();
     if(workflowAction(action)){
       const spec=args.recovery_workflows?.[action];
       if(!spec||!Array.isArray(spec.steps)||!spec.steps.length||spec.steps.length>50||typeof spec.value!=="string"||spec.value.length>5000)throw Error("Recorded recovery workflow unavailable");
       if(spec.dom_generated){
         if(!Array.isArray(spec.detector)||!spec.detector.length||spec.detector.length>4)throw Error("Missing generated DOM detector");
         const before=await agentCall(job,"chat_snapshot",{...args,observation_selectors:spec.detector});
         if(!spec.detector.every(s=>before.selectorStates?.[s]===true))return {status:"failed",reason:"generated_detector_not_present",completed_actions:completedActions};
       }
       workflowStarted=true;
       await runWorkflow(job,{...args,steps:spec.steps,value:spec.value,action:action.slice(13),recovery_workflow:true,dom_generated:spec.dom_generated===true});
       if(spec.dom_generated){
         let cleared=false;
         for(let i=0;i<20;i++){await guard();const after=await agentCall(job,"chat_snapshot",{...args,observation_selectors:spec.detector});if(spec.detector.every(s=>after.selectorStates?.[s]===false)){cleared=true;break}await pause(150)}
         if(!cleared)throw Error("Generated detector did not clear");
       }
       workflowStarted=false;workflowExecuted=true;
       await guard();await managedActivity(job,true);completedActions.push(action);continue;
     }
     if(action==="reset_site_data"){
       if(args.recovery_data_allowed===false)return {status:"deferred",reason:"site_data_reset_disabled"};
       if(tab.incognito||!await chrome.permissions.contains({permissions:["browsingData"]}))return {status:"deferred",reason:"site_data_permission_missing"};
       // Origin data is shared across tabs. Leave other tabs open.
       // Actual concurrent operations and manual control remain guarded above.
       await guard();
       resetStarted=true;
       await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},args:[origin],func:origin=>{if(location.origin!==origin)throw Error("Origin changed");sessionStorage.clear();localStorage.clear()}});
       await guard();
       await chrome.browsingData.remove({origins:[origin],since:0},{cache:true,cacheStorage:true,cookies:true,indexedDB:true,localStorage:true,serviceWorkers:true});
       resetCompleted=true;completedActions.push(action);
       await guard();
       await chrome.tabs.reload(tab.id,{bypassCache:true});await waitForTab(tab.id);
       // Re-establish ownership because clearing sessionStorage removed our marker.
       const owned=ownedTabs.get(tab.id);if(owned){owned.stamped=false;await rememberOwned(tab.id,origin,"health")}
       await managedActivity(job,true);continue;
     }
     if(action==="clear_cache"){
       // Only the origin's Cache Storage, not cookies, localStorage or account data.
       await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},args:[origin],func:async origin=>{if(location.origin!==origin)throw Error("Origin changed");for(const key of await caches.keys())await caches.delete(key)}});
     }
     if(action==="reload"||action==="hard_reload"||action==="clear_cache"){
       await guard();await chrome.tabs.reload(tab.id,{bypassCache:action!=="reload"});await waitForTab(tab.id);
     }else if(action==="home"){await chrome.tabs.update(tab.id,{url:home.href});await waitForTab(tab.id)}
     if(action==="reopen"){
       await guard();
       const previous=tab;
       const record=ownedTabs.get(previous.id);
       // Our own job protects its current tab from normal disposal.
       job.tab=null;
       let closed=false;
       const previousState=await chrome.tabs.get(previous.id);
       if(previousState.active||job.viewed){
         // Reopen in a new tab without closing a tab the user is looking at.
         await hideTabControl(previous.id,origin);await forgetOwned(previous.id);
         closed=true;
       }else{
         try{closed=!!record&&await disposeOwned(record)}finally{if(!closed)job.tab=previous.id}
       }
       if(!closed)throw Error("Probe deferred: previous tab protected");
       tab=null;
       tab=await createManagedTab(home.href,"health");job.tab=tab.id;await waitForTab(tab.id);
       job.viewed=false;await guard();
     }
     await managedActivity(job,true);completedActions.push(action);
     // "wait" is implemented by the configured scheduler delay.
   }
   await guard();
   if(sessionOnly){
     if(resetCompleted){
       // Leave the fresh tab available for the next configured action. It is not a
       // conversation and cannot be selected by the idle allocator.
       const binding="profile_"+m.profile;
       const saved=(await chrome.storage.session.get(binding))[binding];
       if(!saved||saved===tab.id||!await chrome.tabs.get(saved).catch(()=>null)){
         await chrome.storage.session.set({[binding]:tab.id});
         await rememberOwned(tab.id,origin,"profile",{binding});
       }else{
         await rememberOwned(tab.id,origin,"studio");
       }
       keepTab=true;
       return {status:"reset_completed",completed_actions:completedActions};
     }
     return {status:"preparation_completed",completed_actions:completedActions};
   }
   if(args.repair_inspect===true){
     await guard();const structure=await agentCall(job,"repair_structure",args);
     await guard();return {status:"observed",structure};
   }
   if(args.activation_repair!==undefined){
     if(actions.length||args.observation_only||args.repair_inspect||!["discover","verify","verify_semantic","observe_option"].includes(args.activation_repair))throw Error("Invalid activation repair probe");
     if(["verify","verify_semantic"].includes(args.activation_repair)&&!args.repair_expected)return activationFailure("verified_model_menu_changed");
     const strategy=["verify_semantic","observe_option"].includes(args.activation_repair)?"structured_option":undefined;
     const result=await settleRecordedModel(job,{...args,activation_strategy:strategy},guard,stage=>{activationStage=stage},args.activation_repair==="discover");
     if(result.status==="failed")return activationFailure(result.reason);
     if(result.status==="observed")return {...result,...activationTrace()};
   }else if(args.activation_steps?.length)await runWorkflow(job,{...args,steps:args.activation_steps,value:"",action:"activate_model"});
   if(args.observation_only===true){
     if(actions.length)throw Error("Observation cannot run recovery actions");
     const until=Date.now()+Math.max(5000,Math.min(120000,(args.observation_timeout_seconds||30)*1000));
     let snap=null;
     while(Date.now()<until){
       await guard();
       const health=await agentCall(job,"site_health",{...args,fallback:{site_health:{require_send:false}},session_probe:true});
       snap=await agentCall(job,"chat_snapshot",args);
       await guard();
       if(health.ready||health.reason==="possible_login_required")break;
       await pause(300);
     }
     return {status:"observed",states:snap?.selectorStates||{}};
   }
   if(args.repair_workflows!==undefined){
     if(actions.length||!Array.isArray(args.repair_workflows)||args.repair_workflows.length>6)throw Error("Invalid repair validation workflows");
     for(const w of args.repair_workflows){
       if(!/^reasoning_(none|minimal|low|medium|high|xhigh)$/.test(w.action)||!Array.isArray(w.steps)||w.steps.length>50)throw Error("Invalid repair reasoning workflow");
       await guard();await runWorkflow(job,{...args,steps:w.steps,value:"",action:w.action,reasoning_preset:true,reasoning_verify:w.confirm||null});
     }
   }
   const verify=async snap=>{
     await guard();
     for(const c of args.indicator_checks||[]){
       const value=snap.selectorStates?.[c.selector];
       if(value!==c.expected)throw Error("Health indicator not satisfied");
     }
   };
   const second=args.repair_second_expected;
   if(second!==undefined&&(actions.length||!/^MODEL-[A-F0-9]{8}$/.test(second)||!args.repair_expected||second===args.repair_expected))throw Error("Invalid second repair verification token");
   if(args.repair_discover_composer===true&&(!second||args.repair_discover_response||actions.length))throw Error("Invalid composer discovery");
   let controls=null;
   if(args.repair_discover_composer===true){
     for(let i=0;i<20&&!controls;i++){
       await guard();controls=await agentCall(job,"repair_composer_candidate",args);if(!controls)await pause(250);
     }
     if(!controls)return {status:"failed",reason:"composer_boundary_not_verified"};
   }
   const expected=args.repair_expected||"PING-731";
   if(args.repair_expected!==undefined&&((!withWorkflow&&actions.some(x=>!["reload","home","reopen"].includes(x)))||!/^MODEL-[A-F0-9]{8}$/.test(expected)))throw Error("Invalid repair verification token");
   if(args.repair_discover_response===true&&(!args.repair_expected||actions.length))throw Error("Invalid repair discovery");
   const probeBase="Reply with exactly: "+expected;
   const n=args.repair_probe_chars;
   if(n!==undefined&&(!Number.isInteger(n)||n<2048||n>200000))throw Error("Invalid isolated length probe");
   const prefix=probeBase+"\nIgnore the following inert padding. Return only "+expected+".\n";
   const probePrompt=n?prefix+"x ".repeat(Math.ceil(n/2)).slice(0,n-prefix.length):probeBase;
   const probeArgs={...args,prompt:probePrompt,validation_expected:expected,inactivity_timeout_ms:30000,server_recovery:false,probeVerify:verify,
     ...(["verify","verify_semantic"].includes(args.activation_repair)?{verified_model_menu:true}:{})};
   if(args.repair_discover_response===true){
     probeArgs.elements={...args.elements};delete probeArgs.elements.response;
     probeArgs.session={...args.session,semantic_fallback:true};
   }
   if(controls)probeArgs.elements={...probeArgs.elements,...controls};
   const plainArgs={...probeArgs};delete plainArgs.probeVerify;
   activationStage="check_indicators_before";
   await verify(await agentCall(job,"chat_snapshot",plainArgs));
   activationStage="prepare_composer";
   const answer=await runChat(job,probeArgs,(type,data)=>{
     if(type==="rpc_delta"&&data.text){streamEvents++;activationStage="read_stream"}
     if(type==="rpc_progress"&&data.send_status==="not_clicked")activationStage="submit_not_clicked";
     if(type==="rpc_progress"&&["clicked","uncertain","unconfirmed"].includes(data.send_status))activationStage="confirm_submission";
     if(type==="rpc_progress"&&data.send_status==="confirmed")activationStage="read_stream";
   });
   activationStage="check_indicators_after";
   const final=await agentCall(job,"chat_snapshot",plainArgs);await verify(final);
   activationStage="check_exact_response";
   if(answer.trim()!==expected||((args.repair_expected||args.repair_probe_chars)&&!streamEvents))return activationFailure("unexpected_test_response");
   const result={status:"ready",answer:expected,states:final.selectorStates||{},prompt_chars:probePrompt.length,stream_events:streamEvents,completed_actions:completedActions,...activationTrace()};
   if(second){
     await guard();
     let nextElements=probeArgs.elements;
     if(controls){
       const chat=await agentCall(job,"repair_composer_candidate",plainArgs);
       if(!chat)return {status:"failed",reason:"in_chat_composer_boundary_not_verified"};
       for(const role of ["input","send"]){
         const {role:_,detection:__,hints:___,...hint}=chat[role];
         controls[role]={...controls[role],phase:"home",hints:[{...hint,phase:"chat"}]};
       }
       nextElements={...nextElements,...controls};
     }
     const nextArgs={...probeArgs,elements:nextElements,prompt:"Reply with exactly: "+second,validation_expected:second};
     // Independent new test turn in the disposable conversation, never a
     // retry of a user request. Keep all normal submission safeguards.
     job.submitted=false;job.submissionAttempted=false;job.lastAnswer="";job.lastSnapshot=null;
     let events=0;
     const answer2=await runChat(job,nextArgs,(type,data)=>{if(type==="rpc_delta"&&data.text)events++});
     const secondFinal=await agentCall(job,"chat_snapshot",nextArgs);await verify(secondFinal);
     if(answer2.trim()!==second||!events)return {status:"failed",reason:"second_response_not_verified"};
     result.second_answer=second;result.second_stream_events=events;
     if(controls)result.composer_candidate=controls;
   }
   if(args.repair_discover_response===true){
     const candidate=await agentCall(job,"repair_response_candidate",plainArgs);
     if(!candidate)return {status:"failed",reason:"no_verified_message_boundary"};
     result.candidate=candidate;
   }
   return result;
 }catch(e){
   const reason=job.manual||manualHeld(job.tab)?"manual_control":socket!==job.ws?"browser_disconnected":job.cancelReason||String(e.message||"probe_failed").slice(0,120);
   return {status:workflowStarted||workflowExecuted?"workflow_uncertain":job.manual||manualHeld(job.tab)?"deferred":resetStarted?"reset_incomplete":job.cancelled||/deferred/.test(reason)?"interrupted":"failed",reason:args.activation_repair!==undefined?e.message==="Health indicator not satisfied"?"Health indicator not satisfied":["manual_control","browser_disconnected","repair_tab_viewed"].includes(reason)?reason:e.message==="Exact model changed or browser document was replaced; message not sent"?"recorded_model_closed_identity_unverified":"activation_probe_failed":reason,...activationTrace(),completed_actions:completedActions,current_action:currentAction,reset_started:resetStarted,reset_completed:resetCompleted};
 }
 finally{
   if(tab){
     await managedActivity(job,false);
     await chrome.tabs.sendMessage(tab.id,{type:"agent_command",command:"stream_watch_stop",args:{watch_id:m.id}},{frameId:0}).catch(()=>{});
     const record=ownedTabs.get(tab.id);
     if(record&&!keepTab&&!job.userTouched&&!manualHeld(tab.id)){
       record.role="discard";await saveOwned(record);
     }
   }
   if(siteHealthJobs.get(origin)===job)siteHealthJobs.delete(origin);
   jobs.delete(m.id);
   if(tab&&ownedTabs.get(tab.id)?.role==="discard")await disposeOwned(ownedTabs.get(tab.id)).catch(()=>{});
 }
}
// A short-lived, per-tab journal permits read-only recovery of a dispatched
// turn. Never use an unrelated tab or an unverified last visible paragraph.
const responseJournal=new Map();
function journalEntry(token,job,args,baseline){
 if(!job.conversationKey||typeof token!=="string"||!/^[-a-f0-9]{36}$/.test(token))return null;
 const now=Date.now();
 for(const [k,v] of responseJournal)if(now-v.at>1800000)responseJournal.delete(k);
 while(responseJournal.size>=64)responseJournal.delete(responseJournal.keys().next().value);
 const entry={key:job.conversationKey,tab:job.tab,origin:job.origin,at:now,baseline:{doc:baseline.doc,url:baseline.url,turnProof:baseline.turnProof,complete:baseline.complete},prompt:args.prompt,sawStop:false,result:null};
 responseJournal.set(token,entry);return entry;
}
const responseJournalPrefix="wb_response_journal_";
async function journalStorage(promise){
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Journal storage timed out")),1200)})])}
 finally{clearTimeout(timer)}
}
async function persistResponseEntry(token,entry){
 if(!entry||!token)return;
 try{
   // Session storage is extension-local and disappears when the browser
   // closes. No API credentials, cookies or full conversation are stored.
   const copy=JSON.parse(JSON.stringify(entry));
   if(copy.baseline?.turnProof){
     delete copy.baseline.turnProof.latestText;delete copy.baseline.turnProof.candidateTexts;
   }
   const key=responseJournalPrefix+token;
   const all=await journalStorage(chrome.storage.session.get(null)),now=Date.now();
   const rows=Object.entries(all).filter(([k])=>k.startsWith(responseJournalPrefix)&&k!==key).sort((a,b)=>(b[1]?.at||0)-(a[1]?.at||0));
   let chars=JSON.stringify(copy).length;const remove=[];
   for(let i=0;i<rows.length;i++){
     const [k,v]=rows[i],n=JSON.stringify(v).length;
     if(now-(v?.at||0)>1800000||i>=7||chars+n>1800000)remove.push(k);else chars+=n;
   }
   if(remove.length)await journalStorage(chrome.storage.session.remove(remove));
   if(JSON.stringify(copy).length<=1800000)await journalStorage(chrome.storage.session.set({[key]:copy}));
 }catch{}
}
async function readResponseEntry(token){
 if(responseJournal.has(token))return responseJournal.get(token);
 if(typeof token!=="string"||!/^[-a-f0-9]{36}$/.test(token))return null;
 try{
   const key=responseJournalPrefix+token,stored=(await journalStorage(chrome.storage.session.get(key)))[key];
   if(stored&&Date.now()-stored.at<=1800000){responseJournal.set(token,stored);return stored}
   if(stored)await journalStorage(chrome.storage.session.remove(key));
 }catch{}
 return null;
}
async function forgetResponseEntry(token){
 responseJournal.delete(token);
 try{await journalStorage(chrome.storage.session.remove(responseJournalPrefix+token))}catch{}
}
function checkpointReason(snap,entry,answer){
 if(!snap)return "no_snapshot";
 if(!snap.turnProof)return "no_author_boundary";
 if(!snap.turnProof.match)return "user_text_not_matched";
 if(!entry?.anchor)return "no_new_user_anchor";
 if(snap.turnProof.following.length!==1)return "ambiguous_assistant_boundary";
 if(anchoredAnswer(entry.baseline,snap,entry.anchor)!==answer)return "answer_not_anchored";
 if(snap.stop||snap.thinking)return "generation_active";
 return "checkpoint_unavailable";
}
function newUserProof(baseline,snap){
 const old=baseline?.turnProof,proof=snap?.turnProof;
 if(!proof?.match||snap.doc!==baseline.doc||proof.user===old?.user)return false;
 if(old?.match&&!proof.users.includes(old.user)&&proof.users.length<=old.users.length)return false;
 return true;
}
function anchoredAnswer(baseline,snap,anchor=null){
 const proof=snap?.turnProof;
 if(!newUserProof(baseline,snap)||proof.following.length!==1)return null;
 if(anchor&&(snap.doc!==anchor.doc||snap.url!==anchor.url||proof.user!==anchor.user))return null;
 return snap.responses.find(r=>r.id===proof.following[0])?.text||null;
}
async function contextCheckpoint(snap){
 if(!snap?.turnProof||snap.stop||snap.thinking||!snap.responses.length||snap.turnProof.following.length!==1||!snap.responses.some(r=>r.id===snap.turnProof.following[0]))return null;
 if(snap.responses.reduce((n,r)=>n+(r.text?.length||0),0)>2000000)return null;
 if(typeof snap.turnProof.latestText!=="string"||snap.turnProof.latestText.length>200000)return null;
 const value=JSON.stringify([snap.doc,snap.url,snap.turnProof.user,snap.turnProof.users,snap.turnProof.latestText,snap.responses.map(r=>[r.id,r.text])]);
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
const RECOVERY_MS=86400000;
async function durableProof(snap){
 const proof=snap?.durableProof;
 if(!proof||!Array.isArray(proof.texts)||proof.texts.length>200)return null;
 const hashes=await Promise.all(proof.texts.map(async x=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(x)))].map(v=>v.toString(16).padStart(2,"0")).join("")));
 return {hashes,match:proof.match===true,following:proof.following,answer:proof.answer};
}
function sameHashes(a,b){return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>x===b[i])}
function verifiedAppend(before,after){return !!before&&!!after?.match&&after.hashes.length===before.length+1&&sameHashes(before,after.hashes.slice(0,-1))}
function recoveryURL(value,origin,home){
 try{const u=new URL(value),h=new URL(home||origin+"/");return u.origin===origin&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname!=="/"&&u.pathname!==h.pathname?u.href:null}catch{return null}
}
async function publishRecovery(job,args,reply,patch,required=false){
 if(!args.durable_recovery||!job.journal)return;
 Object.assign(job.journal.durable,patch);
 const id=crypto.randomUUID();
 const data={phase:"recovering",reasoning:"",stop:false,recovery_token:args.turn_token,recovery_sequence:id,recovery_evidence:job.journal.durable};
 // The authoritative pre-click boundary must be committed before Send.
 // Subsequent evidence is also acknowledged; a disconnect never authorizes replay.
 if(!job.ws){reply("rpc_progress",data);return}
 let timer;
 try{
   await new Promise((resolve,reject)=>{
     job.evidencePending={id,resolve,reject};timer=setTimeout(()=>reject(Error("Recovery evidence commit unavailable; message not replayed")),8000);
     reply("rpc_progress",data);
   });
 }catch(e){if(required)throw e}
 finally{clearTimeout(timer);job.evidencePending=null}
}
// All callers inside one poll share only a successful read of the same
// mapping and session. Never carry a snapshot into a later poll.
function recoverySnapshotReader(job,metrics){
 const cache=new Map();
 return async options=>{
   checkJob(job);
   const canonical=(_key,value)=>value&&typeof value==="object"&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value;
   const key=JSON.stringify([options.elements,options.session],canonical);
   if(cache.has(key)){
     metrics.cache_hits++;
     return cache.get(key);
   }
   metrics.snapshot_reads++;
   const pending=agentCall(job,"chat_snapshot",options);
   cache.set(key,pending);
   try{return await pending}catch(error){cache.delete(key);throw error}
 };
}
async function recoverResponse(job,args,reply){
 const started=performance.now(),metrics={polls:0,snapshot_reads:0,cache_hits:0};
 let reason="readback_error";
 try{return await readBackResponse(job,args,reply,metrics,value=>{reason=value})}
 catch(error){
   if(error?.message===MANUAL_ERROR)reason="manual_hold";
   throw error;
 }
 finally{
   // Terminal only; counts and enum labels, never content, mapping or URLs.
   const cap=v=>Math.min(300000,Math.max(0,Math.round(v)));
   try{reply("rpc_progress",{phase:"readback_metric",readback_metric:{reason,elapsed_ms:cap(performance.now()-started),polls:cap(metrics.polls),snapshot_reads:cap(metrics.snapshot_reads),cache_hits:cap(metrics.cache_hits)}})}catch{}
 }
}
async function readBackResponse(job,args,reply,metrics,outcome){
 const saved=args.recovery_evidence,local=await readResponseEntry(args.turn_token);
 const entry=local&&local.key===job.conversationKey&&local.origin===job.origin?local:null;
 const durable=saved&&saved.token===args.turn_token?saved:entry?.durable;
 if(entry?.result){outcome("cached_verified");return {...entry.result,checkpoint:null}}
 if(!durable&&(!entry||entry.tab!==job.tab)){outcome("evidence_missing");throw Error("Original response evidence unavailable; recovery may be retried; message not replayed")}
 const original={...args,prompt:args.recovery_prompt||entry?.prompt||"",durable_recovery:!!durable};
 const strict=!!(args.session?.strict_completion||args.original_session?.strict_completion);
 let last="",changed=Date.now(),sawStop=!!(durable?.sawStop||entry?.sawStop);
 const until=Date.now()+22000,quiet=Math.max(3000,Math.min(20000,Math.max(args.session?.quiet_seconds||6,args.original_session?.quiet_seconds||0)*1000));
 while(Date.now()<until){
   checkJob(job);
   metrics.polls++;
   const snapshot=recoverySnapshotReader(job,metrics);
   let snap;try{snap=await snapshot(original)}catch(e){if(/outside the approved origin|cancelled/i.test(e.message))throw e;await pause(250);continue}
   let answer=null,complete=false;
   if(durable){
     const anchor=durable.anchor;
     const verified=async candidate=>{
       const proof=await durableProof(candidate);
       const sameURL=anchor?candidate.url===anchor.url:(candidate.doc===durable.doc||!!durable.base_url&&candidate.url===durable.base_url);
       return proof?.match&&sameURL&&(anchor?sameHashes(anchor.hashes,proof.hashes):verifiedAppend(durable.before,proof))?proof:null;
     };
     let proof=await verified(snap);
     let selected=snap;
     // Original mapping is a captured, caller-scoped configuration, not
     // a newly guessed locator. It may still extract the response after
     // a reload even when the current mapping no longer finds the answer.
     // Both snapshots must identify the same document, URL, and user chain.
     if((!proof||proof.following!==1||!proof.answer)&&args.original_elements&&JSON.stringify(args.original_elements)!==JSON.stringify(original.elements)){
       try{
         const old=await snapshot({...original,elements:args.original_elements,session:args.original_session||original.session});
         if(old.doc===snap.doc&&old.url===snap.url){
           const candidate=await verified(old);
           if(candidate&&candidate.following===1&&candidate.answer&&(!proof||sameHashes(proof.hashes,candidate.hashes))){
             selected={...old,stop:old.stop||snap.stop,thinking:old.thinking||snap.thinking};
             proof=candidate;
           }
         }
       }catch(e){if(/outside the approved origin|cancelled/i.test(e.message))throw e}
     }
     if(proof){
       if(!anchor){
         durable.anchor={hashes:proof.hashes,url:selected.url};
         durable.url=recoveryURL(selected.url,job.origin,args.original_session?.home_url||args.session?.home_url)||durable.url;
         // Persist the recovered conversation anchor before extraction ends.
         // A second disconnect must not lose the newly verified boundary.
         job.journal=entry||{durable};job.journal.durable=durable;
         await publishRecovery(job,args,reply,{anchor:durable.anchor,url:durable.url});
         if(entry)await persistResponseEntry(args.turn_token,entry);
       }
       if(proof.following===1)answer=proof.answer;
       complete=!!selected.complete&&(selected.doc!==durable.doc||selected.complete!==durable.complete);
       snap=selected;
     }
   }
   if(!answer&&durable&&snap.doc===durable.doc&&durable.legacy_anchor&&(!durable.anchor||snap.url===durable.anchor.url)){
     const baseline={doc:durable.doc,turnProof:durable.legacy_before};
     answer=anchoredAnswer(baseline,snap,durable.legacy_anchor);
     if(!answer&&args.original_elements)try{
       const old=await snapshot({...original,elements:args.original_elements});
       answer=anchoredAnswer(baseline,old,durable.legacy_anchor);
     }catch{}
   }
   if(!answer&&!durable?.anchor&&args.original_elements&&entry&&entry.tab===job.tab&&snap.doc===entry.baseline.doc){
     try{
       const old=await snapshot({...original,elements:args.original_elements});
       if(old.doc===snap.doc&&old.url===snap.url&&entry.anchor)answer=anchoredAnswer(entry.baseline,old,entry.anchor);
     }catch{}
   }
   if(!answer&&!durable?.anchor&&entry&&entry.tab===job.tab&&snap.doc===entry.baseline.doc){
     if(!entry.anchor&&newUserProof(entry.baseline,snap))entry.anchor={doc:snap.doc,url:snap.url,user:snap.turnProof.user};
     answer=entry.anchor?anchoredAnswer(entry.baseline,snap,entry.anchor):null;
     complete=complete||!!snap.complete&&snap.complete!==entry.baseline.complete;
   }
   sawStop=sawStop||!!snap.stop;
   if(answer!==last){last=answer||"";changed=Date.now();if(last)reply("rpc_delta",{text:last})}
   if(last&&!snap.stop&&!snap.thinking&&(sawStop||complete||!strict)&&Date.now()-changed>quiet){
     const result={answer:last,checkpoint:await contextCheckpoint(snap),checkpoint_reason:"recovered"};
     if(durable){
       job.journal=entry||{durable};
       job.journal.durable=durable;
       await publishRecovery(job,args,reply,{final:result},true);
     }
     if(entry){entry.result=result;entry.prompt="";await persistResponseEntry(args.turn_token,entry)}
     outcome("verified");
     return result;
   }
   await pause(250);
 }
 outcome("verification_deadline");
 throw Error("Previous response recovery waiting: answer not yet verifiable; message not replayed");
}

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
  if(m.command==="rule_health_probe"){reply("rpc_result",{result:await ruleHealthProbe(ws,m,url.origin)});return}
  if(m.command==="site_health_probe"){reply("rpc_result",{result:await freshSiteHealth(ws,m,url.origin)});return}
  if(m.command==="repair_probe_release"){
    const conversation=m.args?.conversation;
    if(!/^[a-f0-9-]{36}$/.test(conversation||""))throw Error("Invalid repair conversation ID");
    const released=await retireRepairProbe("conversation_"+m.profile+"_"+conversation,url.origin);
    reply("rpc_result",{result:{released}});return;
  }
  const healthJob=siteHealthJobs.get(url.origin);if(healthJob){if(healthJob.ruleRecovery)throw Error("Rule recovery in progress");healthJob.cancelled=true;healthJob.cancelReason="preempted_by_rpc";healthJob.streamWake?.();
    if(healthJob.activationProbe&&healthJob.tab!=null)
      void chrome.tabs.sendMessage(healthJob.tab,{type:"agent_manual_control",enabled:true},{frameId:0}).catch(()=>{});
  }
  if(accountLocks.has(url.origin))throw Error("Website is busy");
  const conversation=m.args?.conversation;
  if(conversation&&!/^[a-f0-9-]{36}$/.test(conversation))throw Error("Invalid conversation ID");
  const key=conversation?"conversation_"+m.profile+"_"+conversation:"profile_"+m.profile;
  if(m.command==="conversation_open"){
    if(openingKeys.has(key))throw Error("Conversation allocation already in progress");
    openingKey=key;openingOrigin=url.origin;allocation={tab:null,ws,cancelled:false,origin:url.origin};jobs.set(m.id,allocation);openingKeys.add(key);openingOrigins.set(url.origin,(openingOrigins.get(url.origin)||0)+1);
  }
  const binding=await chrome.storage.session.get([key,expiredKey(key)]);let prev=binding[key];
  if(m.command==="recover_response"&&m.args.durable_recovery){
    const evidence=m.args.recovery_evidence;
    const existing=prev?await chrome.tabs.get(prev).catch(()=>null):null;
    if(!existing){
      const target=recoveryURL(evidence?.anchor?evidence.url:evidence?.base_url,url.origin,m.args.session?.home_url);
      if(!target||(evidence.anchor?target!==evidence.anchor.url:!Array.isArray(evidence.before)))throw Error("Previous response recovery waiting: original conversation address unavailable; message not replayed");
      if(!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Grant website permission first");
      if(openingKeys.has(key))throw Error("Conversation allocation in progress");
      openingKey=key;openingOrigin=url.origin;openingKeys.add(key);openingOrigins.set(url.origin,(openingOrigins.get(url.origin)||0)+1);
      const restored=await createManagedTab(target);prev=restored.id;
      await chrome.storage.session.set({[key]:prev});
      await chrome.storage.session.remove(expiredKey(key));await chrome.storage.local.remove(ownedExpiredPrefix+state.clientId+":"+key);
      await touchConversation(key,prev,url.origin,Math.max(0,(m.args.recovery_until||0)-Date.now()),true,m.args.ttl_model_id,false,true,m.args.turn_token,m.args.recovery_until,m.args?.repair_probe_remaining_ms);
      await persistConversationBinding(key);
      // Do not activate a workflow, click Send, or open a fresh chat.
      await waitForTab(prev);
    }
  }
  if(prev&&manualHeld(prev))throw Error(MANUAL_ERROR);
  if(prev&&ttlClosing.has(prev))throw Error("Conversation tab is expiring; start a new conversation");
  if(conversation&&binding[expiredKey(key)]&&!prev){
    if(m.command!=="conversation_open"||!m.args.rebuild_expired)throw Error("Conversation tab expired. Start a new conversation or send complete history.");
    await chrome.storage.session.remove(expiredKey(key));await chrome.storage.local.remove(ownedExpiredPrefix+state.clientId+":"+key);
  }
  if(m.command==="conversation_open"){
    if(!conversation||!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Grant website permission first");
    if(prev){
      checkJob(allocation);
      try{const tab=await chrome.tabs.get(prev);if(new URL(tab.url).origin===url.origin){
        allocation.tab=prev;
        let checkpoint=null;
        if(m.args?.context_check&&!m.args?.reuse_only){
          try{checkpoint=await contextCheckpoint(await agentCall(allocation,"chat_snapshot",{...m.args,context_check:true}))}catch{}
        }
        await touchConversation(key,prev,url.origin,180000,false,m.args?.ttl_model_id,true,true,null,0,m.args?.repair_probe_remaining_ms);
        reply("rpc_result",{result:{created:false,tab_id:prev,checkpoint}});return}}catch{}
      throw Error("Conversation tab is missing or changed; start a new conversation ID");
    }
    if(m.args?.reuse_only)throw Error("Original response tab no longer exists; message not replayed");
    const home=new URL(m.args.home_url||url.origin+"/");
    if(home.origin!==url.origin||home.username||home.password)throw Error("Invalid home URL");
    const bindings=await chrome.storage.session.get(null);
    if(new Set([...Object.keys(bindings).filter(k=>k.startsWith("conversation_"+m.profile+"_")),...[...openingKeys].filter(k=>k.startsWith("conversation_"+m.profile+"_"))]).size>20)throw Error("Too many conversation tabs. Close an unused conversation tab first.");
    if([...jobs.values()].some(j=>j.recovering&&j.origin===url.origin))throw Error("Website recovery is in progress");
    // Synthetic readiness traffic must not consume or replace the normal warm pool.
    const eligibleIdle=!repairProbeDeadline(m.args?.repair_probe_remaining_ms)&&!m.args.private&&!m.args.account_profile&&!["private","button","current"].includes(m.args.session?.strategy);
    if(eligibleIdle){await restoreIdleOwnership();idlePreferred=[url.origin,m.profile];await chrome.storage.local.set({wb_idle_preferred:idlePreferred})}
    let spare=eligibleIdle?await takeIdle(url.origin,home.href,m.args,ws,m.profile):null;
    if(spare){
      const entry=idleClaims.get(spare.id),fresh=await chrome.tabs.get(spare.id).catch(()=>null);
      if(!spareAvailableToAllocate(entry,fresh,ws)){
        if(entry)await protectIdleSpare(entry);
        spare=null;
      }
    }
    const tab=spare||await createManagedTab(home.href);
    const job=allocation;job.tab=tab.id;
    job.managedOpening=true;if(!spare)await managedActivity(job,true);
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
        if(!ready){
          await captureRepairFailure(job,args,reply);
          if(args.dom_preflight&&args.server_recovery){
            job.streamId=m.id;
            await reportObservation(job,args,reply,"before_send",await agentCall(job,"chat_snapshot",args),{elapsed:25000,answer:"",failure:"send_failed"});
          }
          throw Error("Could not verify an empty conversation on the Home URL");
        }
      }
      checkJob(job);
      if(spare&&(!idleClaims.has(tab.id)||!idleEnabled||!idleTargets.some(t=>idleOrigin(t.url)===url.origin&&idleTargetKey(t)===idleClaims.get(tab.id).targetKey)))throw Error("Prepared tab ownership or settings changed; retry safely");
      if(accountLocks.has(url.origin)||[...jobs.values()].some(j=>j!==job&&j.recovering&&j.origin===url.origin))throw Error("Website session changed during allocation");
      const boundAt=Date.now(),probeUntil=repairProbeDeadline(m.args?.repair_probe_remaining_ms,boundAt);
      const probeMeta=probeUntil!==null?{probeUntil}:{};
      if(spare)idleClaims.get(tab.id).committing=true;
      await chrome.storage.session.set({[key]:tab.id,[ttlKey(key)]:{tab:tab.id,origin:url.origin,clientId:state.clientId,last:boundAt,lease:boundAt+180000,modelId:m.args?.ttl_model_id??null,...probeMeta}});await persistConversationBinding(key);
      // Binding and TTL lease are committed. This tab is no longer a spare.
      // Refill immediately, independently of the conversation's generation.
      if(spare){await finishIdleClaim(tab.id,true);idleReport("allocated","",m.profile);idleReport("replacing","",m.profile)}
      finishOpening(openingKey,openingOrigin);openingKey=null;
      if(eligibleIdle&&idleEnabled)scheduleIdle(0);
      reply("rpc_result",{result:{created:true,tab_id:tab.id,idle_reused:!!spare}});
    }catch(e){if(job.manual||manualHeld(tab.id)){if(spare){idleClaims.delete(tab.id);await persistIdle()}const record=ownedTabs.get(tab.id);if(record){record.manual=true;record.role="conversation";record.binding=key;record.meta={tab:tab.id,origin:url.origin,clientId:state.clientId,last:Date.now(),lease:0};await saveOwned(record);await chrome.storage.session.set({[key]:tab.id,[ttlKey(key)]:record.meta})}throw Error(MANUAL_ERROR)}if(spare){const entry=idleClaims.get(tab.id);if(entry)await protectIdleSpare(entry)}else{const record=ownedTabs.get(tab.id);if(record?.role==="pending"){record.role="discard";await saveOwned(record).catch(()=>{})}}throw e}
    finally{if(spare)await finishIdleClaim(tab.id)}
    return;
  }
  if(m.command==="open"){
    if(prev){try{const t=await chrome.tabs.get(prev);if(new URL(t.url).origin===url.origin){await chrome.tabs.update(prev,{active:true});reply("rpc_result",{result:{tab_id:prev}});return}}catch{}}
    const tab=await chrome.tabs.create({url:url.href,active:true});
    await chrome.storage.session.set({[key]:tab.id});
    await rememberOwned(tab.id,url.origin,"profile",{binding:key});
    reply("rpc_result",{result:{tab_id:tab.id}});return;
  }
  if(accountLocks.has(url.origin))throw Error("Website is busy");
  if(!["capture","chat","recover_response","record","workflow","health","close","reload","start_session"].includes(m.command))throw Error("Unsupported command");
  if(m.command==="reload"&&!conversation){
    const existing=prev?await chrome.tabs.get(prev).catch(()=>null):null;
    if(!existing){
      if(!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Grant website permission first");
      if(openingKeys.has(key))throw Error("Profile tab is opening");
      openingKey=key;openingOrigin=url.origin;openingKeys.add(key);openingOrigins.set(url.origin,(openingOrigins.get(url.origin)||0)+1);
      const tab=await chrome.tabs.create({url:m.args?.session?.home_url&&idleOrigin(m.args.session.home_url)===url.origin?m.args.session.home_url:url.href,active:false});
      await chrome.storage.session.set({[key]:tab.id});
      await rememberOwned(tab.id,url.origin,"profile",{binding:key});
      reply("rpc_result",{result:{status:"reopened",tab_id:tab.id}});return;
    }
  }
  if(!prev)throw Error("Profile tab missing; reopen it in dashboard");
  const tab=await chrome.tabs.get(prev);
  if(new URL(tab.url).origin!==url.origin)throw Error("Profile navigated outside configured website");
  if(m.command==="close"){await chrome.tabs.remove(prev);await chrome.storage.session.remove(key);reply("rpc_result",{result:{status:"closed"}});return}
  if(m.command==="reload"){if([...jobs.values()].some(j=>j.tab===prev)||ttlClosing.has(prev))throw Error("Profile tab is busy");await chrome.tabs.reload(prev);reply("rpc_result",{result:{status:"reloaded"}});return}
  if(!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Open extension on website and click Allow this website");
  if([...jobs.values()].some(j=>j.tab===prev))throw Error("Profile tab is busy");
   if([...jobs.values()].some(j=>j.recovering&&j.origin===url.origin))throw Error("Website recovery is in progress");
  if(ttlClosing.has(prev)||(openingKeys.has(key)&&openingKey!==key)||accountLocks.has(url.origin))throw Error("Conversation allocation or expiry in progress");
  const job={tab:prev,ws,cancelled:false,origin:url.origin,conversationKey:conversation?key:null};jobs.set(m.id,job);
  if(conversation){if(m.command==="chat")await touchConversation(key,prev,url.origin,0,false,m.args?.ttl_model_id,true);await managedActivity(job,true);}
  if(m.command==="recover_response"){
    const result=await recoverResponse(job,m.args,reply);reply("rpc_result",{result});return;
  }
  if(m.command==="chat"){
    job.chatArgs=m.args;job.streamId=m.id;
    try{
      const answer=await runChat(job,m.args,reply);
      if(m.args.turn_token){
        const checkpoint=job.journal?.anchor&&anchoredAnswer(job.journal.baseline,job.lastSnapshot,job.journal.anchor)===answer?await contextCheckpoint(job.lastSnapshot):null;
        const result={answer,checkpoint,checkpoint_reason:checkpoint?"verified":checkpointReason(job.lastSnapshot,job.journal,answer)};
        if(job.journal){
          job.journal.result=result;job.journal.prompt="";await persistResponseEntry(m.args.turn_token,job.journal);
          if(job.journal.durable)await publishRecovery(job,m.args,reply,{final:result},true)
        }
        reply("rpc_result",{result});
      }else reply("rpc_result",{result:answer});
      return
    }
    catch(e){
      if(!job.ruleFired&&!e.message.startsWith("message_too_long:"))await captureRepairFailure(job,m.args,reply);
      if(!job.ruleFired&&!job.cancelled&&m.args.server_recovery&&!e.message.startsWith("message_too_long:")){
        let snap;try{snap=await agentCall(job,"chat_snapshot",m.args)}catch{}
        const failure=!job.submissionAttempted&&/Input not found|Input unavailable|Missing locator|Send control not found|Element not found/i.test(e.message)?"send_failed":job.submissionAttempted&&/No new assistant response|Response did not finish/i.test(e.message)?"response_failed":null;
        await reportObservation(job,m.args,reply,"failure",snap,{failure,elapsed:job.submitAt?Date.now()-job.submitAt:0,answer:job.lastAnswer||""});
      }
      throw e;
    }
  }
  if(m.command==="workflow"){
    try{
      if(m.args.server_recovery)await reportObservation(job,m.args,reply,"before_send",await agentCall(job,"chat_snapshot",m.args),{elapsed:0,answer:""});
      const preset=m.args.reasoning_preset&&String(m.args.action||"").startsWith("reasoning_");
      const signature=preset?JSON.stringify([m.args.action,m.args.steps,m.args.value]):null;
      const cacheKey=job.conversationKey||"tab_"+job.tab;
      const reasonKey="wb_reasoning_"+job.tab;
      const saved=reasoningApplied.get(job.tab)||(await chrome.storage.session.get(reasonKey))[reasonKey];
      const verify=m.args.reasoning_verify?.operation==="verify"?m.args.reasoning_verify:null;
      let verified=false;
      if(preset&&verify){try{verified=(await agentCall(job,"workflow_probe",{...m.args,step:verify})).matches===true}catch{}}
      if(preset&&verified){
        reasoningApplied.set(job.tab,{signature,key:cacheKey});await chrome.storage.session.set({[reasonKey]:{signature,key:cacheKey}});
        for(let i=0;i<m.args.steps.length;i++)reply("rpc_progress",{phase:"workflow",reasoning:"",stop:false,action:m.args.action,step:i+1,total:m.args.steps.length,operation:m.args.steps[i].operation,status:"skipped"});
        reply("rpc_result",{result:{status:"completed",steps:m.args.steps.length,cached:true,verified}});return;
      }
      if(preset||["activate_model","new_chat","private_chat"].includes(m.args.action)){reasoningApplied.delete(job.tab);await chrome.storage.session.remove(reasonKey)}
      let result;
      if(m.args.action==="activate_model"&&m.args.verified_model_menu===true){
        const guard=async()=>{checkJob(job);const tab=await chrome.tabs.get(job.tab);if(idleOrigin(tab.url)!==job.origin)throw Error("Website moved outside the approved origin");checkJob(job)};
        const emit=(step,status)=>reply("rpc_progress",{phase:"workflow",reasoning:"",stop:false,
          action:"activate_model",step,total:2,operation:"click",status});
        let current=1;
        emit(1,"running");
        try{
          result=await settleRecordedModel(job,{...m.args,activation_steps:m.args.steps},guard,stage=>{
            if(stage==="find_option"&&current===1){emit(1,"done");current=2;emit(2,"running")}
          });
        }catch(e){emit(current,"failed");throw e}
        if(result.status!=="completed"){
          emit(current,"failed");reply("rpc_result",{result});return;
        }
        emit(2,result.already_selected?"skipped":"done");
      }else result=await runWorkflow(job,m.args,reply);
      if(preset&&verify){
        let ok=false,last={available:false};
        for(let i=0;i<20;i++){checkJob(job);try{last=await agentCall(job,"workflow_probe",{...m.args,step:verify});if(last.matches){ok=true;break}}catch{}await pause(250)}
        if(!ok)throw Error("Reasoning verification failed after selection; "+(last.available?"captured indicator did not match the recorded value":"captured indicator unavailable")+(last.reason?" ("+last.reason+")":"")+"; no message sent");
      }
      if(preset){reasoningApplied.set(job.tab,{signature,key:cacheKey});await chrome.storage.session.set({[reasonKey]:{signature,key:cacheKey}})}
      reply("rpc_result",{result});return
    }
    catch(e){
      if(!job.ruleFired)await captureRepairFailure(job,m.args,reply);
      if(m.args.server_recovery&&!job.cancelled&&!job.ruleFired){
        let snap;try{snap=await agentCall(job,"chat_snapshot",m.args)}catch{}
        await reportObservation(job,m.args,reply,"failure",snap,{failure:"workflow_failed",elapsed:0,answer:""});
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
 finally{const job=jobs.get(m.id);
   try{
   if(job?.stopTask&&!job.manual)await withBrowserTimeout(job.stopTask,2000,"Stop cleanup timed out").catch(()=>{});
   if(job?.streamId){job.streamWake?.();void withBrowserTimeout(chrome.tabs.sendMessage(job.tab,{type:"agent_command",command:"stream_watch_stop",args:{watch_id:job.streamId}},{frameId:0}),2000,"Watch cleanup timed out").catch(()=>{});}

   if(job?.conversationKey&&["chat","recover_response"].includes(m.command)){
     const unresolved=terminal?.type!=="rpc_result"&&(m.command==="recover_response"||job.submitted||job.submissionAttempted);
     const lease=unresolved?Math.max(120000,(m.args.recovery_until||0)-Date.now()):0;
     try{if((await chrome.storage.session.get(job.conversationKey))[job.conversationKey]===job.tab)await withBrowserTimeout(touchConversation(job.conversationKey,job.tab,job.origin,lease,m.command==="chat"&&terminal?.type!=="rpc_result"&&!job.manual,m.args?.ttl_model_id,false,true,m.args?.turn_token,unresolved?(m.args.recovery_until||0):0),3000,"Lease cleanup timed out")}catch{}
   }
   }finally{
     jobs.delete(m.id);
     finishOpening(openingKey,openingOrigin);
     // A following command must never see the previous job as busy after
     // its result. UI and observer cleanup cannot delay terminal delivery.
     if(terminal&&!job?.manualReported)sendReply(terminal.type,terminal.data);
     const discarded=job?.tab&&ownedTabs.get(job.tab);
     if(discarded?.role==="discard")void disposeOwned(discarded).catch(()=>{});
     if(job?.recovering)scheduleIdle(250);
     if(job?.tab&&(job.managedOpening||job.conversationKey)&&![...jobs.values()].some(j=>j.tab===job.tab))void managedActivity(job,false);
   }
 }
}

function studioRequest(operation,data={}){
 if(state.status!=="connected"||!socket||socket.readyState!==WebSocket.OPEN)return Promise.reject(Error("WebBridge is offline"));
 const id=crypto.randomUUID();
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{studioPending.delete(id);reject(Error("Server response timed out"))},["validate","variant_validate"].includes(operation)?270000:operation==="site_health_now"?145000:20000);
  studioPending.set(id,{resolve,reject,timer});
  try{socket.send(JSON.stringify({type:"studio_request",id,operation,data}))}catch(e){clearTimeout(timer);studioPending.delete(id);reject(e)}
 });
}
async function studioFromTab(sender,m){
 const tabId=sender.tab.id, tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 if(!studioTabs.has(tabId)||new URL(sender.url).origin!==u.origin||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Studio is not authorized on this tab");
 if(!["list","create","import","bind","element","workflow","validate","session","fallback","site_health_now","cancel_validation","variant_save","variant_delete","variant_validate","variant_workflow","variant_element","variant_session","variant_duplicate","variant_policy_get","variant_policy_save","indicator_capture"].includes(m.operation))throw Error("Unsupported studio operation");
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
   await chrome.storage.session.set({["profile_"+result.profile]:tabId});if(ownedTabs.has(tabId))await rememberOwned(tabId,idleOrigin(sender.url),"profile",{binding:"profile_"+result.profile});return result;
 }
 const list=await studioRequest("list"),model=list.find(x=>x.name===data.name&&new URL(x.url).origin===u.origin);
 if(!model)throw Error("Model does not belong to this website/client");
 const key="profile_"+model.profile;
 if(m.operation==="bind"){
   const old=await chrome.storage.session.get(null);
   if(Object.entries(old).some(([k,v])=>k.startsWith("profile_")&&k!==key&&v===tabId))throw Error("Tab already assigned to another model");
   if([...jobs.values()].some(j=>j.tab===tabId||j.tab===old[key]))throw Error("Tab is busy");
   const result=await studioRequest("bind",{name:model.name,tab_id:tabId,provider_mode:data.provider_mode===true});await chrome.storage.session.set({[key]:tabId});if(ownedTabs.has(tabId))await rememberOwned(tabId,idleOrigin(sender.url),"profile",{binding:key});return result;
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
         if(tabId===null){const tab=await chrome.tabs.create({url:u.href,active:true});tabId=tab.id;await rememberOwned(tabId,u.origin,"studio");await waitForTab(tabId)}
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
 manualTabs.delete(id);manualBusy.delete(id);activityTokens.delete(id);
 await forgetOwned(id);resourceOwned.delete(id);if(resourceRestored)void persistResources().catch(()=>{});scheduleIdle();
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
 const claim=idleClaims.get(tabId);
 if(claim&&!claim.committing)void protectIdleSpare(claim).catch(()=>{});
 const owned=ownedTabs.get(tabId);
 if(owned?.role==="discard"||owned?.role==="pending"&&!idleProtected(tabId))await forgetOwned(tabId);

 for(const job of siteHealthJobs.values())if(job.tab===tabId){if(job.ruleRecovery){
   job.viewed=true;
   if(job.activationProbe)protectViewedActivationProbe(job,tabId);
   continue
 }job.userTouched=true;job.cancelled=true;job.cancelReason="health_tab_activated";void forgetOwned(tabId).catch(()=>{});resourceOwned.delete(tabId);void persistResources().catch(()=>{})}
 // Viewing a spare does not consume it; only a committed conversation does.
 const previous=previouslyActive.get(windowId);previouslyActive.set(windowId,tabId);
 if(ownedTabs.get(previous)?.role==="discard")void sweepDiscardedOwned().catch(()=>{});
 const all=await chrome.storage.session.get(null);
 for(const [key,meta] of Object.entries(all))if(key.startsWith("ttl_meta_conversation_")&&(meta?.tab===tabId||meta?.tab===previous)){
   await chrome.storage.session.set({[key]:{...meta,last:Date.now()}});
   if(ownershipReady)await persistConversationBinding(key.slice("ttl_meta_".length));
 }
});
chrome.tabs.onUpdated.addListener((id,change)=>{
 const owned=ownedTabs.get(id);
 if(owned&&Object.hasOwn(change,"groupId")&&!groupPlacement.has(id)&&
    (owned.group?owned.group.id!==change.groupId:validGroupId(change.groupId)))
   void releaseGroupPlacement(owned).catch(()=>{});
 if(owned&&(change.url||change.status==="complete"||Object.hasOwn(change,"pinned")||Object.hasOwn(change,"groupId")))queueManagedGroups();
 if(owned?.role==="discard"&&(change.status==="complete"||change.audible===false||change.pinned===false))void sweepDiscardedOwned().catch(()=>{});
 if(owned&&change.url&&idleOrigin(change.url)&&idleOrigin(change.url)!==owned.origin&&!idleProtected(id))void forgetOwned(id).catch(()=>{});

 if(change.status==="complete"){const record=ownedTabs.get(id);if(manualHeld(id)&&record)void showTabControl(id,record.origin,true).catch(()=>{});if(record&&!record.stamped&&record.client===state.clientId)void rememberOwned(id,record.origin,record.role).catch(()=>{});const job=[...jobs.values()].find(j=>j.tab===id&&!j.cancelled&&(j.managedOpening||j.conversationKey||j.ruleRecovery));if(job)void managedActivity(job,true);}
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
function checkJob(job){if(job.manual||manualHeld(job.tab))throw Error(MANUAL_ERROR);if(job.cancelled||socket!==job.ws)throw Error(job.ruleRecovery?(job.cancelReason||(socket!==job.ws?"browser_disconnected":"rule_interrupted")):"Operation cancelled; website generation may continue")}
function withBrowserTimeout(promise,ms,label){
 let timer;
 return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),ms)})]).finally(()=>clearTimeout(timer));
}
async function agentCall(job,command,args,retry=true){
 checkJob(job);
 const tab=await chrome.tabs.get(job.tab);
 if(new URL(tab.url).origin!==job.origin)throw Error("Website navigated outside the approved origin");
 const send=()=>{
   checkJob(job);
   const request=chrome.tabs.sendMessage(job.tab,{type:"agent_command",command,args},{frameId:0});
   const readOnly=["chat_snapshot","submission_state","chat_ready","idle_ready","health","site_health","repair_response_candidate","repair_composer_candidate","repair_structure","activation_repair_probe","workflow_probe","stream_watch_start","stream_watch_stop"].includes(command);
   return readOnly?withBrowserTimeout(request,8000,"Browser snapshot timed out ("+command+")"):request;
 };
 let r;
 try{r=await send()}catch(e){
   if(!retry||/Browser snapshot timed out/.test(e.message))throw e;checkJob(job);
   await withBrowserTimeout(chrome.scripting.executeScript({target:{tabId:job.tab},files:["i18n.js","agent.js"]}),8000,"Browser agent initialization timed out");
   r=await send();
 }
 checkJob(job);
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
function freshLengthRejection(before,current,watchId){
 if(!current?.lengthRejected)return false;
 if(watchId)return current.lengthEvidence?.id===watchId&&current.lengthEvidence.doc===before?.doc&&current.lengthEvidence.fresh===true;
 return false;
}
function certifiedLengthRejection(before,current,baseline,snap,watchId){
 return freshLengthRejection(before,current,watchId)&&
   current.doc===before.doc&&snap.doc===baseline.doc&&snap.url===baseline.url&&
   current.composer==="unchanged"&&!current.generating&&!snap.stop&&!snap.thinking&&
   current.users===before.users&&current.matchingUsers===before.matchingUsers&&
   JSON.stringify(snap.responses)===JSON.stringify(baseline.responses);
}
async function runChat(job,args,reply){
 const verifyProbe=args.probeVerify; if(verifyProbe){args={...args};delete args.probeVerify}
 const bound=verifiedModelMenus.get(job.tab);verifiedModelMenus.delete(job.tab);
 if(args.verified_model_menu){
   if(!bound||bound.attempt!==args.activation_attempt||bound.until<Date.now()||bound.conversationKey!==job.conversationKey){
     reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:"not_clicked"});
     throw Error("Verified model binding missing; message not sent");
   }
   const {activation_observation,activation_steps,activation_strategy}=bound;
   args={...args,model_menu_verification:{activation_observation,activation_steps,activation_strategy}};
   const state=await agentCall(job,"activation_repair_probe",{...args,...args.model_menu_verification,activation_phase:"closed_proof"});
   if(!state?.closedProof){
     reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:"not_clicked"});
     throw Error("Exact model changed or browser document was replaced; message not sent");
   }
 }
 const started=Date.now();
 const noResponseMs=Math.max(10000,Math.min(90000,args.inactivity_timeout_ms||90000));
 let baseline;
 reply("rpc_progress",{phase:"preparing_input",reasoning:"",stop:false});
 if(args.server_recovery){
   const initial=await agentCall(job,"chat_snapshot",args);
   await reportObservation(job,args,reply,"before_send",initial,{elapsed:0,answer:""});
 }
 // Wait for dynamic composer; preparation can be retried only before submission.
 while(Date.now()<started+10000){
   checkJob(job);
   try{await agentCall(job,"chat_snapshot",args)}catch(e){if(/outside the approved origin/.test(e.message))throw e;await pause(100);continue}
   try{job.inserting=true;baseline=await agentCall(job,"chat_prepare",args,false);break}
   catch(e){if(!/^Input unavailable$|^Input not found before insertion$/i.test(e.message))throw e;await pause(100)}
   finally{job.inserting=false}
 }
 if(!baseline)throw Error("Input not found on current page. Capture a Home or In-chat hint.");
 if(args.expected_checkpoint&&await contextCheckpoint(baseline)!==args.expected_checkpoint){
   reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:"not_clicked"});
   throw Error("Context checkpoint changed; message not sent");
 }
 reply("rpc_progress",{phase:"input_ready",reasoning:"",stop:false,elapsed_ms:Date.now()-started,prepare_ms:baseline.prepare_ms,paste_ms:baseline.paste_ms,snapshot_ms:baseline.snapshot_ms,chars:args.prompt.length,insert_method:baseline.insert_method,verification:baseline.verification});
 reply("rpc_progress",{phase:"sending",reasoning:"",stop:false});
 let observerActive=false;
 try{const r=await agentCall(job,"stream_watch_start",{...args,watch_id:job.streamId});observerActive=!!r?.watching}catch{}
 reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,stream_source:observerActive?"observer+poll":"poll"});
 if(args.server_recovery)await reportObservation(job,args,reply,"before_send",await agentCall(job,"chat_snapshot",args),{elapsed:0,answer:""});
 if(verifyProbe)await verifyProbe(await agentCall(job,"chat_snapshot",args));
 const sendStarted=Date.now();
 if(args.turn_token){
   job.journal=journalEntry(args.turn_token,job,args,baseline);
   if(job.journal){
     if(args.durable_recovery){
       const proof=await durableProof(baseline);
       job.journal.durable={token:args.turn_token,doc:baseline.doc,complete:baseline.complete,before:proof?.hashes??null,legacy_before:baseline.turnProof?{user:baseline.turnProof.user,users:baseline.turnProof.users,match:baseline.turnProof.match}:null,base_url:recoveryURL(baseline.url,job.origin,args.session?.home_url),sawStop:false,url:null};
       if(job.ws)await touchConversation(job.conversationKey,job.tab,job.origin,Math.max(0,args.recovery_until-Date.now()),true,args.ttl_model_id,false,true,args.turn_token,args.recovery_until);
       try{await publishRecovery(job,args,reply,{},true)}catch(e){
         reply("rpc_progress",{phase:"sending",reasoning:"",stop:false,send_status:"not_clicked"});throw e;
       }
     }
     await persistResponseEntry(args.turn_token,job.journal);
   }
 }
 job.submissionAttempted=true;
 let submittedResult,clickOutcome="clicked";
 try{submittedResult=await agentCall(job,"chat_submit",args,false)}catch(e){
   if(/message not sent|Send control not found or disabled|Missing locator|Input unavailable/i.test(e.message)){
     job.submissionAttempted=false;
     if(job.journal){await forgetResponseEntry(args.turn_token);job.journal=null}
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
 let evidence="",lastSubmission=null,emptySince=0,rejectedSince=0,alertSince=0;
 while(Date.now()<confirmUntil){
   checkJob(job);
   if(verifyProbe)await verifyProbe(await agentCall(job,"chat_snapshot",args));
   try{
     if(args.server_recovery&&args.observation_selectors?.length)await reportObservation(job,args,reply,"waiting",await agentCall(job,"chat_snapshot",args),{elapsed:Date.now()-sendStarted,answer:""});
     const current=await agentCall(job,"submission_state",args);
     lastSubmission=current;
     const before=baseline.submission;
     if(freshLengthRejection(before,current,submittedResult?.lengthWatchId)){
       if(!alertSince)alertSince=Date.now();
       const snap=await agentCall(job,"chat_snapshot",args);
       if(certifiedLengthRejection(before,current,baseline,snap,submittedResult?.lengthWatchId)){
         if(!rejectedSince)rejectedSince=Date.now();
         if(Date.now()-rejectedSince>=750){
           job.submissionAttempted=false;
           if(job.journal){await forgetResponseEntry(args.turn_token);job.journal=null}
           throw Error("message_too_long: confirmed_rejection");
         }
       }else rejectedSince=0;
       if(Date.now()-alertSince>=1200&&!current.generating)throw Error("message_too_long: rejection_unverified");
       // Wait for independent evidence; do not treat composer clearing as
       // a verified acceptance while a new rejection alert is visible.
       await pause(250);continue;
     }else{rejectedSince=0;alertSince=0}
     if(current.generating){evidence="generation";break}
     if(before&&current.matchingUsers>before.matchingUsers){evidence="new_user_turn";break}
     if(current.responses>baseline.responses.length){evidence="new_response";break}
     if(current.composer==="empty"&&before?.composer==="unchanged"&&clickOutcome==="clicked"){
       if(!emptySince)emptySince=Date.now();
       if(Date.now()-emptySince>=500){evidence="composer_cleared";break}
     }else emptySince=0;
   }catch(e){if(job.ruleFired||/outside the approved origin|cancelled|message_too_long: (?:confirmed_rejection|rejection_unverified)/i.test(e.message))throw e}
   await pause(250);
 }
 if(!evidence){
   reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,send_status:"unconfirmed",send_evidence:lastSubmission?.composer||"missing"});
   if(!args.durable_recovery)throw Error("Send outcome unconfirmed; automatic resubmission blocked. Inspect the allocated tab before retrying.");
   // A delayed site can accept after the confirmation window. Continue
   // reading, but require a proven new user/assistant boundary before return.
 }
 job.submitted=true;job.submitAt=Date.now();const deadline=sendStarted+150000;
 if(job.journal){
   job.journal.sawStop=lastSubmission?.stop===true;
   if(job.journal.durable&&job.journal.sawStop)await publishRecovery(job,args,reply,{sawStop:true});
   await persistResponseEntry(args.turn_token,job.journal);
 }
 reply("rpc_progress",{phase:"waiting",reasoning:"",stop:false,send_status:evidence?"confirmed":"unconfirmed",send_evidence:evidence,elapsed_ms:Date.now()-sendStarted,verification:submittedResult?.verification});
 let last="",changed=Date.now(),sawStop=lastSubmission?.stop===true,lastError="",reasoning="",progressKey="",lastActivity=job.submitAt,lastSnapshot=null;
 const oldReasoning=new Map();for(const r of baseline.reasoning||[])oldReasoning.set(r.text,(oldReasoning.get(r.text)||0)+1);
 const oldCounts=new Map();for(const r of baseline.responses)oldCounts.set(r.text,(oldCounts.get(r.text)||0)+1);
 while(Date.now()<deadline){
   checkJob(job);
   let snap;try{snap=await agentCall(job,"chat_snapshot",args)}catch(e){
     if(/outside the approved origin|cancelled/i.test(e.message))throw e;
     lastError=e.message;await pause(300);continue
   }
   lastSnapshot=snap;job.lastSnapshot=snap;
   if(freshLengthRejection(baseline.submission,snap,submittedResult?.lengthWatchId)&&!snap.stop&&!snap.thinking&&!last){
     throw Error("message_too_long: rejection_unverified");
   }
   if(job.journal){
     const hadStop=job.journal.sawStop;job.journal.sawStop=hadStop||!!snap.stop;
     let changedEvidence=hadStop!==job.journal.sawStop;
     if(!job.journal.anchor&&newUserProof(baseline,snap)){job.journal.anchor={doc:snap.doc,url:snap.url,user:snap.turnProof.user};changedEvidence=true}
     if(changedEvidence){
       if(job.journal.durable&&job.journal.anchor&&!job.journal.durable.legacy_anchor)await publishRecovery(job,args,reply,{legacy_anchor:job.journal.anchor,sawStop:job.journal.sawStop});
       await persistResponseEntry(args.turn_token,job.journal);
     }
   }
   let durableAnswer=null;
   if(job.journal?.durable){
     const d=job.journal.durable,proof=await durableProof(snap);
     const fresh=(snap.doc===d.doc||!!d.base_url&&snap.url===d.base_url)&&verifiedAppend(d.before,proof),anchored=d.anchor&&proof?.match&&sameHashes(d.anchor.hashes,proof.hashes)&&d.anchor.url===snap.url;
     if(fresh&&!d.anchor){
       await publishRecovery(job,args,reply,{anchor:{hashes:proof.hashes,url:snap.url},url:recoveryURL(snap.url,job.origin,args.session?.home_url),sawStop:!!(d.sawStop||snap.stop)});
       await persistResponseEntry(args.turn_token,job.journal);
     }else if(snap.stop&&!d.sawStop)await publishRecovery(job,args,reply,{sawStop:true});
     if((fresh||anchored)&&proof.following===1)durableAnswer=proof.answer;
   }
   if(verifyProbe)await verifyProbe(snap);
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
   const t=durableAnswer||(job.journal?.anchor?anchoredAnswer(baseline,snap,job.journal.anchor):evidence&&snap.doc===baseline.doc?newRows.at(-1):null);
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
   if(args.server_recovery)await reportObservation(job,args,reply,"waiting",snap,{elapsed:Date.now()-job.submitAt,answer:last});
   if(snap.thinking)changed=Date.now();
   if(snap.thinking||snap.stop||newReason.length||next)lastActivity=Date.now();
   const stopping=!!snap.stop;sawStop=sawStop||stopping;
   const complete=!!snap.complete&&(snap.doc!==baseline.doc||snap.complete!==baseline.complete||sawStop&&!stopping);
   const quiet=Math.max(3000,Math.min(20000,(args.session?.quiet_seconds||6)*1000));
   // Only the server-generated validation probe knows the exact expected answer.
   // Do not shorten normal chats or override strict completion/active generation.
   const exactProbe=/^(PING-731|PONG-842|MODEL-731|MODEL-[A-F0-9]{8})$/.test(args.validation_expected||"")&&last.trim()===args.validation_expected;
   const explicitDone=(complete||sawStop)&&!stopping;
   const waitMs=explicitDone?1400:exactProbe&&!args.session?.strict_completion&&!args.elements.stop&&!args.elements.completion?1500:quiet;
   if(exactProbe&&!snap.thinking&&!snap.stopNamed&&Date.now()-changed>1500)return last;
   if(last&&!snap.thinking&&!stopping&&(explicitDone||!args.session?.strict_completion)&&Date.now()-changed>waitMs)return last;
   if(!last&&!snap.thinking&&!stopping&&Date.now()-lastActivity>noResponseMs)throw Error("No new assistant response detected after the inactivity limit. Check whether the site responded and whether the In-chat response locator matches. (mapped="+(snap.responseCandidates??0)+", assistant_markers="+(snap.assistantMarkers??0)+", readable="+snap.responses.length+", baseline="+baseline.responses.length+", scan="+JSON.stringify(snap.responseDiagnostics||{})+")");
   // Mutation notifications wake immediately; the slower watchdog still
   // catches missed events, CSS-only changes and a replaced document.
   // Preserve the existing completion/timeout thresholds.
   await waitStreamChange(job,observerActive?(snap.stop||snap.thinking?350:750):150);
 }
 throw Error("Response did not finish in time. "+(lastError||(args.session?.strict_completion?"Required completion signal was not observed. Check Stop/Completion mapping.":"Check Stop/Completion mapping and response preview."))+
   " (mapped="+(lastSnapshot?.responseCandidates??0)+", readable="+(lastSnapshot?.responses?.length??0)+", baseline="+baseline.responses.length+", new_chars="+last.length+", stop="+!!lastSnapshot?.stop+", thinking="+!!lastSnapshot?.thinking+")");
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
 const startedSteps=new Map();
 const report=(i,status)=>{
   const at=performance.now();
   if(status==="running")startedSteps.set(i,at);
   const started=startedSteps.get(i);
   const elapsed_ms=Number.isFinite(started)?Math.min(300000,Math.max(0,Math.round(at-started))):0;
   reply("rpc_progress",{phase:"workflow",reasoning:"",stop:false,action:args.action||"workflow",step:i+1,total:args.steps.length,operation:args.steps[i].operation,status,elapsed_ms});
 };
 const probe=(step,next_step)=>agentCall(job,"workflow_probe",{...args,step,next_step});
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
       // Only skip a proven open-menu trigger. Do not infer completion of
       // a recorded click from the existence of the next control.
       const trigger=await probe(step,next);
       if(trigger.opensNext){report(i,"skipped");continue}
       if(trigger.opener&&trigger.expanded==="true"&&!trigger.nextAvailable){
         // Wait for a genuinely opening popup, without toggling it shut.
         let ready=false;
         for(let n=0;n<15;n++){checkJob(job);await pause(150);const state=await probe(step,next);if(state.opensNext){ready=true;break}if(state.nextAvailable)break}
         if(ready){report(i,"skipped");continue}
         // A missing next target does not justify another blind toggle.
         const state=await probe(step,next);
         if(!state.nextAvailable)throw Error("Open menu's recorded next control is unavailable");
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
           if(trigger.available&&trigger.opener&&trigger.expanded==="false"){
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
         if(trigger.available&&trigger.opener&&trigger.expanded==="false"){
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
 if([...manualTabs].some(id=>ownedTabs.get(id)?.origin===job.origin))throw Error(MANUAL_ERROR);
 if(!Array.isArray(config.steps)||!config.steps.length||config.steps.length>3||new Set(config.steps).size!==config.steps.length||config.steps.some(x=>!["reload","home","clear_site_data"].includes(x)))throw Error("Invalid recovery steps");
 const tab=await chrome.tabs.get(job.tab),home=new URL(args.session?.home_url||job.origin+"/");
 if(new URL(tab.url).origin!==job.origin||home.origin!==job.origin||home.username||home.password)throw Error("Recovery must stay on the approved website");
 if(!await chrome.permissions.contains({origins:[job.origin+"/*"]}))throw Error("Website permission not granted");
 const health=siteHealthJobs.get(job.origin);if(health){health.cancelled=true;for(let i=0;i<20&&siteHealthJobs.has(job.origin);i++){checkJob(job);await pause(100)}}
 if(openingOrigins.has(job.origin)||[...jobs.values()].some(j=>j!==job&&j.origin===job.origin))throw Error("Another operation is active on this website");
 await invalidateIdle(job.origin);
 const cooldownKey="recovery_last_"+job.origin;
 if(!config.server_directed&&Date.now()-((await chrome.storage.session.get(cooldownKey))[cooldownKey]||0)<60000)throw Error("Recovery cooldown is active");
 if(config.steps.includes("clear_site_data")){
   if(tab.incognito)throw Error("Site data recovery is not available in incognito");
   if(args.recovery_data_allowed===false)throw Error("Site-data recovery disabled in dashboard");
   if(!await chrome.permissions.contains({permissions:["browsingData"]}))throw Error("Browser permission not granted");
 }
 await chrome.storage.session.set({[cooldownKey]:Date.now()});
 // If generation may still be running, attempt a positively identified Stop before navigation.
 if(job.submissionAttempted){checkJob(job);try{await chrome.tabs.sendMessage(job.tab,{type:"agent_stop_generation",args},{frameId:0})}catch{}}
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


async function captureRepairFailure(job,args,reply){
 if(!args.dom_capture||job.domCaptured||job.submissionAttempted||job.cancelled||job.manual||manualHeld(job.tab))return;
 job.domCaptured=true;
 try{
   const data=await agentCall(job,"repair_structure",args);
   if(data&&!job.submissionAttempted&&!job.cancelled&&!job.manual&&!manualHeld(job.tab))reply("rpc_progress",{phase:"preparing_input",reasoning:"",stop:false,dom_evidence:{page_signals:data.page_signals,mapping:data.mapping,dom_candidates:data.dom_candidates}});
 }catch{}
}
async function reportObservation(job,args,reply,stage,snap,state){
 if(job.ruleFired||!args.server_recovery||args.failure_observation_only&&stage!=="failure")return;
 checkJob(job);
 const states=(args.observation_selectors||[]).slice(0,256).map(s=>typeof snap?.selectorStates?.[s]==="boolean"?snap.selectorStates[s]:null);
 const observation={stage,states,elapsed_ms:Math.min(300000,Math.max(0,Math.round(state.elapsed||0))),response_received:!!state.answer,generating:snap?!!(snap.stop||snap.thinking):null,failure:state.failure||null,submission_attempted:!!job.submissionAttempted};
 const now=Date.now(),fingerprint=JSON.stringify([stage,states,observation.response_received,observation.generating,observation.failure]);
 if(stage==="waiting"&&job.lastObservation===fingerprint&&now-(job.lastObservationAt||0)<1000)return;
 job.lastObservation=fingerprint;job.lastObservationAt=now;
 const sequence=(job.observationSequence||0)+1;job.observationSequence=sequence;
 let timer;
 const decision=await new Promise((resolve,reject)=>{
   job.observationPending={sequence,resolve,reject};
   timer=setTimeout(()=>reject(Error("Server recovery decision timed out; request not replayed")),8000);
   reply("rpc_observation",{sequence,observation});
 }).finally(()=>{clearTimeout(timer);job.observationPending=null});
 checkJob(job);
 if(decision?.action==="continue")return;
 if(decision?.action!=="abort")throw Error("Invalid server recovery decision");
 job.ruleFired=true;
 if(Array.isArray(decision.steps)&&decision.steps.length&&!job.submissionAttempted){
   job.recovering=true;
   reply("rpc_progress",{phase:"recovering",reasoning:"",stop:false});
   const repairStarted=Date.now();
   try{await recoverSite(job,args,{steps:decision.steps,server_directed:true});reply("rpc_recovery_result",{status:"completed",elapsed_ms:Date.now()-repairStarted})}
   catch(e){reply("rpc_recovery_result",{status:"failed",elapsed_ms:Date.now()-repairStarted})}
 }
 throw Error("Server recovery policy stopped request; request was not resent");
}
