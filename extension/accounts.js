// Browser-local session switcher. Never include a snapshot in a Studio or server response.
const accountLocks=new Set();
const accountKey=origin=>"wb_accounts_v1_"+origin;
const accountScope=(host,domain)=>host===domain.replace(/^\./,"")||host.endsWith("."+domain.replace(/^\./,""));
const accountMetadata=v=>({active:v.active,defaultId:v.defaultId,accounts:v.accounts.map(a=>({id:a.id,name:a.name,saved:!!a.snapshot,updated:a.updated||null}))});
async function accountVault(origin){
 const key=accountKey(origin),v=(await storage.get(key))[key];
 return v||{active:"default",defaultId:"default",accounts:[{id:"default",name:"Default",snapshot:null}]};
}
async function accountCookies(origin,storeId){
 const u=new URL(origin), host=u.hostname, parts=host.split("."), all=new Map();
 // Parent-domain cookies can have paths other than '/', so query domain as well as URL.
 const queries=[{url:origin+"/",storeId},...parts.map((_,i)=>({domain:parts.slice(i).join("."),storeId})).filter(q=>q.domain.includes(".")||q.domain===host)];
 for(const q of queries)for(const c of await chrome.cookies.getAll(q)){
   if(!accountScope(host,c.domain))continue;
   if(c.partitionKey)throw Error("Partitioned cookies are not supported for account switching");
   all.set(JSON.stringify([c.name,c.domain,c.path,c.storeId]),c);
 }
 return [...all.values()];
}
function cookieURL(c){return (c.secure?"https://":"http://")+c.domain.replace(/^\./,"")+(c.path.startsWith("/")?c.path:"/")}
async function accountSnapshot(tabId,origin,storeId){
 const result=await chrome.scripting.executeScript({target:{tabId},args:[origin],func:expected=>{
   if(location.origin!==expected)throw Error("Website changed");
   const entries=s=>Array.from({length:s.length},(_,i)=>s.key(i)).filter(k=>k!==null).map(k=>[k,s.getItem(k)]);
   return {local:entries(localStorage),session:entries(sessionStorage)};
 }});
 const snapshot={cookies:await accountCookies(origin,storeId),...result[0].result};
 if(JSON.stringify(snapshot).length>1500000)throw Error("Account session is too large to save");
 return snapshot;
}
async function accountRestore(tabId,origin,storeId,snapshot){
 const current=await accountCookies(origin,storeId);
 for(const c of current){
   const removed=await chrome.cookies.remove({url:cookieURL(c),name:c.name,storeId});
   if(!removed)throw Error("Could not remove a site cookie");
 }
 for(const c of snapshot.cookies||[]){
   if(!accountScope(new URL(origin).hostname,c.domain))throw Error("Invalid saved cookie scope");
   if(c.expirationDate&&c.expirationDate<=Date.now()/1000)continue;
   const details={url:cookieURL(c),name:c.name,value:c.value,path:c.path,secure:c.secure,httpOnly:c.httpOnly,sameSite:c.sameSite,storeId};
   if(!c.hostOnly)details.domain=c.domain;
   if(!c.session&&c.expirationDate)details.expirationDate=c.expirationDate;
   const set=await chrome.cookies.set(details);
   if(!set)throw Error("Could not restore a saved site cookie");
 }
 await chrome.scripting.executeScript({target:{tabId},args:[origin,snapshot.local||[],snapshot.session||[]],func:(expected,local,session)=>{
   if(location.origin!==expected)throw Error("Website changed");
   localStorage.clear();sessionStorage.clear();
   for(const [k,v] of local)localStorage.setItem(k,v);
   for(const [k,v] of session)sessionStorage.setItem(k,v);
 }});
}
async function accountAction(tabId,origin,data){
 const key=accountKey(origin),op=data.action||"list";
 if(op==="list")return accountMetadata(await accountVault(origin));
 if(!["save","new","switch","delete","default","rename"].includes(op))throw Error("Unsupported account action");
 const health=siteHealthJobs.get(origin);if(health){health.cancelled=true;for(let i=0;i<20&&siteHealthJobs.has(origin);i++)await pause(100)}
 if(accountLocks.has(origin)||openingOrigins.has(origin)||[...jobs.values()].some(j=>j.origin===origin))throw Error("Website is busy");
 accountLocks.add(origin);
 try{
   if(["save","new","switch"].includes(op))await invalidateIdle(origin);
   const tab=await chrome.tabs.get(tabId),u=new URL(tab.url);
   if(u.origin!==origin||tab.incognito)throw Error("Account switching requires an approved normal browser tab");
   const vault=await accountVault(origin),active=vault.accounts.find(a=>a.id===vault.active),target=vault.accounts.find(a=>a.id===data.id);
   if(!active)throw Error("Active account missing");
   const name=String(data.name||"").trim();
   if(["new","rename"].includes(op)&&(!name||name.length>60||vault.accounts.some(a=>a.name===name&&a.id!==data.id)))throw Error("Enter a unique account name");
   if(op==="delete"){if(!target||target.id===vault.active)throw Error("Switch away from the active account before deleting it");vault.accounts=vault.accounts.filter(a=>a!==target);if(vault.defaultId===target.id)vault.defaultId=vault.active}
   else if(op==="default"){if(!target)throw Error("Account not found");vault.defaultId=target.id}
   else if(op==="rename"){if(!target)throw Error("Account not found");target.name=name}
   else{
     const store=(await chrome.cookies.getAllCookieStores()).find(x=>x.tabIds.includes(tabId));
     if(!store)throw Error("Cookie store not found");
     const otherTabs=(await chrome.tabs.query({})).filter(x=>x.id!==tabId&&store.tabIds.includes(x.id));
     const before=await accountSnapshot(tabId,origin,store.id);
     const related=otherTabs.some(x=>{try{const host=new URL(x.url).hostname;return host===u.hostname||before.cookies.some(c=>accountScope(host,c.domain))||(target?.snapshot?.cookies||[]).some(c=>accountScope(host,c.domain))}catch{return false}});
     if(related)throw Error("Close other tabs of this website before saving or switching accounts");
     if(op==="save"){active.snapshot=before;active.updated=Date.now()}
     else{
       if(op==="switch"&&(!target||!target.snapshot))throw Error("Account has no saved session");
       if(op==="switch"&&target.id===active.id)return accountMetadata(vault);
       if(op==="new"&&vault.accounts.length>=12)throw Error("Maximum 12 accounts per website");
       active.snapshot=before;active.updated=Date.now();
       const next=op==="new"?{id:crypto.randomUUID(),name,snapshot:{cookies:[],local:[],session:[]},updated:Date.now()}:target;
       // Persist a rollback copy before changing the live session. No secrets leave local storage.
       await storage.set({[key]:vault});
       try{
         await accountRestore(tabId,origin,store.id,next.snapshot);
         if(op==="new")vault.accounts.push(next);
         vault.active=next.id;
         await storage.set({[key]:vault});
       }catch(e){
         try{await accountRestore(tabId,origin,store.id,before)}catch{throw Error("Account switch failed; the saved original session is still available")}
         throw e;
       }
       await chrome.tabs.reload(tabId);
       return accountMetadata(vault);
     }
   }
   await storage.set({[key]:vault});return accountMetadata(vault);
 }finally{accountLocks.delete(origin);scheduleIdle(250)}
}
