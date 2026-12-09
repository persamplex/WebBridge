let socket, timer, reconnectTimer, attempt = 0, generation = 0;
const jobs = new Map();
const studioPending=new Map();
const studioTabs=new Set();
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
    if (message.type === "rpc") { void rpc(ws,message); return; }
    if (message.type === "rpc_cancel") { const job=jobs.get(message.id); if(job?.tab) chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{}); return; }
    if (message.type === "auth_ok") {
      attempt = 0;
      report("connected", {clientName: message.client_name,clientId:message.client_id,pingMs:null});
      const ping=()=>{if(socket!==ws||ws.readyState!==WebSocket.OPEN)return;if(pingFlight&&performance.now()-pingFlight.start<10000)return;if(pingFlight)report(state.status,{pingMs:null});const nonce=crypto.randomUUID();pingFlight={nonce,start:performance.now()};ws.send(JSON.stringify({type:"ping",nonce}))};
      clearInterval(pingTimer);pingTimer=setInterval(ping,5000);ping();
      const heartbeat = async () => {
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        const tabs = await chrome.tabs.query({});
        if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
        report("connected", {tabCount: tabs.length});
        ws.send(JSON.stringify({type:"heartbeat",tab_count:tabs.length}));
      };
      clearInterval(timer);
      timer = setInterval(heartbeat, 15000);
      await heartbeat();
      void drainLaunches();
    }
  };
  ws.onclose = async (event) => {
    if (socket !== ws) return;
    socket = undefined;
    for(const job of jobs.values()) if(job.tab) chrome.tabs.sendMessage(job.tab,{type:"agent_cancel"}).catch(()=>{});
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
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if(message.type==="studio_frame"){
    if(!sender.url?.startsWith(chrome.runtime.getURL("studio.html")+"?")||!sender.tab?.id||sender.frameId===0){reply({error:"Unauthorized Studio frame"});return}
    studioFrame(sender,message).then(result=>reply({result}),e=>reply({error:e.message}));return true;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) {
    if(message.type==="studio"&&sender.tab?.id&&sender.frameId===0){
      studioFromTab(sender,message).then(result=>reply({result}),e=>reply({error:e.message}));return true;
    }
    const job=jobs.get(message.id);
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
  if (alarm.name === "reconnect"){if(!socket&&!reconnectTimer)connect();void drainLaunches()}
});
chrome.alarms.create("reconnect", {periodInMinutes: 1});
connect();

async function rpc(ws,m){
 const reply=(type,data)=>{if(socket===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type,id:m.id,...data}))};
 try{
  if(!/^[a-f0-9-]{36}$/.test(m.profile))throw Error("Invalid profile");
  const url=new URL(m.url);
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password)throw Error("Invalid website");
  const key="profile_"+m.profile;
  const prev=(await chrome.storage.session.get(key))[key];
  if(m.command==="open"){
    if(prev){try{const t=await chrome.tabs.get(prev);if(new URL(t.url).origin===url.origin){await chrome.tabs.update(prev,{active:true});reply("rpc_result",{result:{tab_id:prev}});return}}catch{}}
    const tab=await chrome.tabs.create({url:url.href,active:true});
    await chrome.storage.session.set({[key]:tab.id});
    reply("rpc_result",{result:{tab_id:tab.id}});return;
  }
  if(!["capture","chat","record","workflow","health","close","reload"].includes(m.command))throw Error("Unsupported command");
  if(!prev)throw Error("Profile tab missing; reopen it in dashboard");
  const tab=await chrome.tabs.get(prev);
  if(new URL(tab.url).origin!==url.origin)throw Error("Profile navigated outside configured website");
  if(m.command==="close"){await chrome.tabs.remove(prev);await chrome.storage.session.remove(key);reply("rpc_result",{result:{status:"closed"}});return}
  if(m.command==="reload"){await chrome.tabs.reload(prev);reply("rpc_result",{result:{status:"reloaded"}});return}
  if(!await chrome.permissions.contains({origins:[url.origin+"/*"]}))throw Error("Open extension on website and click Allow this website");
  if([...jobs.values()].some(j=>j.tab===prev))throw Error("Profile tab is busy");
  jobs.set(m.id,{tab:prev,ws});
  if(["capture","record"].includes(m.command))await chrome.tabs.update(prev,{active:true});
  await chrome.scripting.executeScript({target:{tabId:prev},files:["agent.js"]});
  const result=await chrome.tabs.sendMessage(prev,{type:"agent_command",id:m.id,command:m.command,args:m.args});
  if(result?.error)throw Error(result.error);
  reply("rpc_result",{result:result.result});
 }catch(e){reply("rpc_error",{error:e.message||"Browser operation failed"})}
 finally{jobs.delete(m.id)}
}

function studioRequest(operation,data={}){
 if(state.status!=="connected"||!socket||socket.readyState!==WebSocket.OPEN)return Promise.reject(Error("WebBridge is offline"));
 const id=crypto.randomUUID();
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{studioPending.delete(id);reject(Error("Server response timed out"))},operation==="validate"?240000:20000);
  studioPending.set(id,{resolve,reject,timer});
  try{socket.send(JSON.stringify({type:"studio_request",id,operation,data}))}catch(e){clearTimeout(timer);studioPending.delete(id);reject(e)}
 });
}
async function studioFromTab(sender,m){
 const tabId=sender.tab.id, tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 if(!studioTabs.has(tabId)||new URL(sender.url).origin!==u.origin||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Studio is not authorized on this tab");
 if(!["list","create","import","bind","element","workflow","validate"].includes(m.operation))throw Error("Unsupported studio operation");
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
   const result=await studioRequest("bind",{name:model.name,tab_id:tabId});await chrome.storage.session.set({[key]:tabId});return result;
 }
 if((await chrome.storage.session.get(key))[key]!==tabId)throw Error("Attach this tab to the model first");
 if([...jobs.values()].some(j=>j.tab===tabId))throw Error("Tab is busy");
 return studioRequest(m.operation,data);
}
async function studioFrame(sender,m){
 const tabId=sender.tab.id, tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 const frameURL=new URL(sender.url), expected=new URL(frameURL.searchParams.get("site"));
 if(!studioTabs.has(tabId)||expected.origin!==u.origin||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Studio is not authorized on this tab");
 const data=m.data||{};
 if(["frame_ready","visibility","resize","move","close"].includes(m.operation)){
   if(m.operation==="frame_ready")frameReady.add(tabId);
   if(m.operation==="resize"&&(!Number.isFinite(data.height)||data.height<0))throw Error("Invalid frame height");
   if(m.operation==="move"&&(!Number.isFinite(data.dx)||!Number.isFinite(data.dy)))throw Error("Invalid frame position");
   return chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:m.operation,data},{frameId:0});
 }
 if(["local_capture","local_test","local_record","local_workflow"].includes(m.operation)){
   if([...jobs.values()].some(j=>j.tab===tabId))throw Error("Browser operation in progress");
   const hiding=["local_capture","local_record"].includes(m.operation);
   if(hiding)await chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:"visibility",data:{visible:false}},{frameId:0});
   try{
     const result=await chrome.tabs.sendMessage(tabId,{type:"studio_local",operation:m.operation,data},{frameId:0});
     if(result?.error)throw Error(result.error);
     return result?.result;
   }finally{
     if(hiding)await chrome.tabs.sendMessage(tabId,{type:"studio_host",operation:"visibility",data:{visible:true}},{frameId:0}).catch(()=>{});
   }
 }
 return studioFromTab({...sender,url:tab.url},{operation:m.operation,data});
}
async function launchStudio(tabId){
 const tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
 if(!["https:","http:"].includes(u.protocol)||!await chrome.permissions.contains({origins:[u.origin+"/*"]}))throw Error("Grant this website access first");
 if(state.status!=="connected")throw Error("Connect to WebBridge first");
 studioTabs.add(tab.id);
 await chrome.scripting.executeScript({target:{tabId:tab.id},files:["agent.js","studio.js"]});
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
chrome.permissions.onAdded.addListener(()=>{void drainLaunches();setTimeout(()=>void drainLaunches(),500)});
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
 studioTabs.delete(id);frameReady.delete(id);
 const bindings=await chrome.storage.session.get(null);
 const stale=Object.entries(bindings).filter(([k,v])=>k.startsWith("profile_")&&v===id).map(([k])=>k);
 if(stale.length)await chrome.storage.session.remove(stale);
});

chrome.tabs.onUpdated.addListener((id,change)=>{if(change.status==="loading"){frameReady.delete(id);studioTabs.delete(id)}});
