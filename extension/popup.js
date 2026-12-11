(async()=>{
const {t,error,init,toggle,staticMarkup}=WB_I18N;await init();staticMarkup(document.body);
const el=id=>document.getElementById(id);
el("language").textContent=WB_I18N.lang==="fa"?"EN":"فا";
el("language").onclick=async()=>{await toggle();location.reload()};
let latestVersion=null;
el("version").textContent="v"+chrome.runtime.getManifest().version;
function connectionVisible(show){el("connection").hidden=!show;el("settings").setAttribute("aria-expanded",String(show))}
function nextStep(){el("nextStep").textContent=t(!connected?"Connect to your server to start.":!siteOrigin?"Open a website to build a model.":"Choose a website to capture and validate a model.")}
let dirty=false,first=true,activeTab=null,siteOrigin=null,activeURL=null,connected=false,launching=false;
function render(s){
 connected=s.status==="connected";
 document.body.classList.toggle("is-connected",connected);
 latestVersion=s.latestVersion||null;
 el("status").className="badge "+s.status;
 el("status").querySelector("span").textContent=t(s.status[0].toUpperCase()+s.status.slice(1));
 el("client").textContent=s.clientName||t("Browser agent");
 el("ping").replaceChildren(document.createTextNode(connected&&Number.isFinite(s.pingMs)?String(s.pingMs):"—"),Object.assign(document.createElement("small"),{textContent:t(" ms")}));
 document.querySelector(".wave").classList.toggle("live",connected);
 el("connect").textContent=connected?t("Reconnect"):t("Connect");
 el("disconnect").disabled=!connected&&s.status!=="connecting";
 el("allow").disabled=launching||!connected||!siteOrigin;
 el("openSite").disabled=launching||!connected;
 if(first){first=false;connectionVisible(!connected)}
 nextStep();
 if(s.error)el("error").textContent=error(s.error);

}
async function send(m){try{const r=await chrome.runtime.sendMessage(m);if(r?.state)render(r.state);if(r?.error)throw Error(r.error);return r}catch(e){el("error").textContent=error(e.message);return null}}
function updatePanel(){try{const u=new URL(el("address").value);if(["https:","http:"].includes(u.protocol))el("panel").href=u.href}catch{}}
function draft(){dirty=true;updatePanel();chrome.storage.local.set({draftAddress:el("address").value,draftKey:el("key").value}).catch(()=>{})}
el("settings").onclick=()=>{connectionVisible(el("connection").hidden)};
el("address").addEventListener("input",draft);el("key").addEventListener("input",draft);
el("show").onclick=()=>{const show=el("key").type==="password";el("key").type=show?"text":"password";el("show").textContent=show?t("Hide"):t("Show")};
el("connect").onclick=async()=>{el("error").textContent="";if(!el("key").value.trim()){el("error").textContent=t("Enter your client key.");return}await send({type:"connect",address:el("address").value.trim(),key:el("key").value.trim()})};
el("disconnect").onclick=()=>send({type:"disconnect"});
chrome.runtime.onMessage.addListener(m=>{if(m.type==="state"){const was=connected;render(m.state);if(!was&&connected){connectionVisible(false);el("error").textContent=""}else if(was&&!connected)connectionVisible(true)}});
send({type:"settings"}).then(r=>{if(!dirty){el("address").value=r?.address||globalThis.WEBBRIDGE_DEFAULT_SERVER;el("key").value=r?.key||"";updatePanel()}if(!r)connectionVisible(true)});
async function site(){try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const u=new URL(tab.url);if(!["http:","https:"].includes(u.protocol))throw Error();activeTab=tab.id;activeURL=u.href;siteOrigin=u.origin+"/*";el("site").textContent=u.hostname;el("site").title=u.hostname;const granted=await chrome.permissions.contains({origins:[siteOrigin]});el("access").textContent=granted?t("Access granted"):t("Needs access");el("access").classList.toggle("granted",granted);el("allow").firstChild.textContent=granted?t("Open Studio")+" ":t("Allow & open Studio")+" ";el("allow").disabled=launching||!connected}catch{el("site").textContent=t("Open a website first");el("allow").disabled=true;siteOrigin=null;el("access").textContent=t("Not granted")}finally{nextStep()}}
async function startStudio(url,tabId){
 if(launching)return;
 launching=true;el("allow").disabled=true;el("openSite").disabled=true;el("error").textContent="";
 const id=crypto.randomUUID(),origin=new URL(url).origin+"/*";
 try{
   if(!connected)throw Error("Connect to WebBridge first");
   // Ask the worker to retain the launch intent before opening the native permission prompt.
   // Both calls start in the original click gesture; popup may be destroyed by Chrome.
   const prepare=chrome.runtime.sendMessage({type:"prepare_studio",id,url,tabId});
   const permission=chrome.permissions.request({origins:[origin]});
   const [r,granted]=await Promise.all([prepare,permission]);
   if(r?.error)throw Error(r.error);
   await chrome.runtime.sendMessage({type:"finish_studio",id,granted});
   if(!granted)throw Error("Website permission not granted");
   el("allow").firstChild.textContent=t("Opening Studio… ");
   el("error").textContent=t("Permission granted. Opening the builder on your website.");
   window.close();
 }catch(e){el("error").textContent=error(e.message);launching=false;el("openSite").disabled=launching||!connected;await site()}
}
el("allow").onclick=()=>{if(siteOrigin&&activeURL)void startStudio(activeURL,activeTab)};

el("choose").onclick=()=>{el("choosebox").hidden=!el("choosebox").hidden;if(!el("choosebox").hidden)el("website").focus()};
el("openSite").onclick=()=>{try{const u=new URL(el("website").value.trim());if(!["https:","http:"].includes(u.protocol)||u.username||u.password)throw Error("Enter a valid HTTP(S) website URL.");void startStudio(u.href,null)}catch(e){el("error").textContent=error(e.message)}};


function compareVersions(a,b){
 const x=a.split(".").map(Number),y=b.split(".").map(Number);
 for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return Math.sign(d)}
 return 0;
}
function updateStatus(message){el("updateStatus").hidden=false;el("updateStatus").textContent=t(message)}
el("reloadExtension").onclick=()=>send({type:"reload_extension"});
el("checkUpdate").onclick=async()=>{
 el("updateDownload").hidden=true;el("checkUpdate").disabled=true;
 try{
   const r=await send({type:"settings"});
   const installed=chrome.runtime.getManifest().version;
   if(latestVersion&&/^\d+(?:\.\d+){1,3}$/.test(latestVersion)&&compareVersions(latestVersion,installed)<=0){updateStatus("You are up to date.");return}
   let result;
   // Native Chrome updates are available only for supported packaged installs.
   try{result=await chrome.runtime.requestUpdateCheck()}catch{}
   if(result?.status==="update_available"){updateStatus("Update ready. Reload when idle.");return}
   const address=r?.address||globalThis.WEBBRIDGE_DEFAULT_SERVER;
   const url=new URL(address);if(url.username||url.password||!["https:","http:"].includes(url.protocol))throw Error("Invalid server address");
   url.pathname=url.pathname.replace(/\/$/,"")+"/downloads/webbridge-extension.zip";url.search="";url.hash="";
   el("updateDownload").href=url.href;el("updateDownload").hidden=false;
   updateStatus(latestVersion?"New version available: "+latestVersion+". "+t("Replace files in the same folder, then Reload. Do not remove the extension."):"Version check unavailable. "+t("Replace files in the same folder, then Reload. Do not remove the extension."));
 }catch(e){updateStatus(e.message)}finally{el("checkUpdate").disabled=false}
};
site();

const managedCopy={
 en:{
 title:"Managed tabs",refresh:"Refresh",loading:"Checking managed tabs…",empty:"WebBridge is not holding any tabs.",unavailable:"Managed-tab details are unavailable. Try reloading the extension.",
 sites:(n,s,one)=>n+" managed · "+s+" "+(one?"site":"sites"),warm:"Ready spare",active:"In use",temporary:"Temporary",protected:"Protected",
 expiry:n=>"Expires in "+n,age:n=>"Open for "+n,min:n=>n+" min",sec:n=>n+" sec"
 },
 fa:{
 title:"تب‌های مدیریت‌شده",refresh:"تازه‌سازی",loading:"در حال بررسی تب‌های مدیریت‌شده…",empty:"WebBridge هیچ تبی رو باز نگه نداشته.",unavailable:"جزئیات تب‌ها در دسترس نیست. افزونه رو دوباره بارگذاری کن.",
 sites:(n,s)=>n+" تب مدیریت‌شده در "+s+" سایت",warm:"رزرو آماده",active:"در حال استفاده",temporary:"موقت",protected:"محافظت‌شده",
 expiry:n=>n+" تا انقضا",age:n=>n+" از زمان باز شدن",min:n=>n+" دقیقه",sec:n=>n+" ثانیه"
 }
};
const copy=managedCopy[WB_I18N.lang]||managedCopy.en;
const states=new Set(["warm","active","temporary","protected"]);
const locale=WB_I18N.lang==="fa"?"fa":"en";
const fmt=new Intl.NumberFormat(locale);
el("managedTitle").textContent=copy.title;
el("refreshManaged").textContent=copy.refresh;
let managedRows=[],managedBusy=false;
function duration(value){
 return value<60?copy.sec(fmt.format(Math.ceil(value))):copy.min(fmt.format(Math.ceil(value/60)));
}
function safeDuration(v){return typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null}
function sanitizeManaged(tabs){
 const seen=new Set(),rows=[];
 for(const raw of tabs){
   if(!raw||!Number.isSafeInteger(raw.id)||raw.id<0||seen.has(raw.id)||!states.has(raw.status))continue;
   if(typeof raw.site!=="string"||!raw.site||raw.site.length>253||!/^[-a-zA-Z0-9.:[\]]+$/.test(raw.site))continue;
   seen.add(raw.id);
   rows.push({id:raw.id,site:raw.site,status:raw.status,age:safeDuration(raw.ageSeconds),
     expires:safeDuration(raw.expiresInSeconds)});
 }
 return rows.sort((a,b)=>a.site.localeCompare(b.site)||a.status.localeCompare(b.status)||a.id-b.id);
}
function renderManaged(){
 const grouped=new Map();
 for(const row of managedRows){
   if(!grouped.has(row.site))grouped.set(row.site,[]);
   grouped.get(row.site).push(row);
 }
 const fragment=document.createDocumentFragment();
 for(const [site,rows] of grouped){
   const item=document.createElement("li"),name=document.createElement("bdi"),list=document.createElement("ul");
   name.className="managed-site";name.textContent=site;list.className="managed-site-tabs";
   for(const row of rows){
     const li=document.createElement("li"),line=document.createElement("div"),status=document.createElement("b"),time=document.createElement("span");
     line.className="managed-tab-row";status.textContent=copy[row.status];
     if(row.expires!==null)time.textContent=copy.expiry(duration(row.expires));
     else if(row.age!==null)time.textContent=copy.age(duration(row.age));
     line.append(status,time);li.append(line);list.append(li);
   }
   item.append(name,list);fragment.append(item);
 }
 el("managedList").replaceChildren(fragment);
 el("managedSummary").textContent=copy.sites(fmt.format(managedRows.length),fmt.format(grouped.size),grouped.size===1);
}
async function refreshManaged(){
 if(managedBusy)return;
 managedBusy=true;el("refreshManaged").disabled=true;
 el("managedMessage").textContent=copy.loading;
 try{
   const r=await chrome.runtime.sendMessage({type:"popup_managed_tabs"});
   if(r?.ok!==true||!Array.isArray(r.tabs))throw Error();
   managedRows=sanitizeManaged(r.tabs);renderManaged();
   el("managedMessage").textContent=managedRows.length?"":copy.empty;
 }catch{
   managedRows=[];renderManaged();el("managedMessage").textContent=copy.unavailable;
 }finally{managedBusy=false;el("refreshManaged").disabled=false}
}
el("refreshManaged").onclick=()=>void refreshManaged();
void refreshManaged();

})();
