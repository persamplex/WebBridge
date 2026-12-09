const el=id=>document.getElementById(id);
let dirty=false;
function render(s){
 el("status").className="badge "+s.status;
 el("status").querySelector("span").textContent=s.status[0].toUpperCase()+s.status.slice(1);
 el("client").textContent=s.clientName||"Not connected";
 el("tabs").textContent=s.tabCount;
 el("error").textContent=s.error||"";
 el("connect").firstChild.textContent=s.status==="connected"?"Reconnect ":"Connect to WebBridge ";
}
async function send(m){try{const r=await chrome.runtime.sendMessage(m);if(r?.state)render(r.state);if(r?.error)el("error").textContent=r.error;return r}catch(e){el("error").textContent=e.message}}
function updatePanel(){try{const u=new URL(el("address").value);if(["https:","http:"].includes(u.protocol))el("panel").href=u.href}catch{}}
function draft(){dirty=true;updatePanel();chrome.storage.local.set({draftAddress:el("address").value,draftKey:el("key").value}).catch(()=>{})}
el("address").addEventListener("input",draft);el("key").addEventListener("input",draft);
el("show").onclick=()=>{const show=el("key").type==="password";el("key").type=show?"text":"password";el("show").textContent=show?"Hide":"Show"};
el("connect").onclick=async()=>{if(!el("key").value.trim()){el("error").textContent="Enter your client key.";return}await send({type:"connect",address:el("address").value.trim(),key:el("key").value.trim()})};
el("disconnect").onclick=()=>send({type:"disconnect"});
chrome.runtime.onMessage.addListener(m=>{if(m.type==="state")render(m.state)});
send({type:"settings"}).then(r=>{if(!dirty){el("address").value=r?.address||globalThis.WEBBRIDGE_DEFAULT_SERVER;el("key").value=r?.key||"";updatePanel()}});
async function site(){try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const u=new URL(tab.url);if(!["http:","https:"].includes(u.protocol))throw Error();const origin=u.origin+"/*";el("site").textContent=u.hostname;const granted=await chrome.permissions.contains({origins:[origin]});el("allow").textContent=granted?"Website access granted ✓":"Allow this website";el("allow").disabled=granted;el("allow").onclick=()=>{chrome.permissions.request({origins:[origin]}).then(site).catch(e=>el("error").textContent=e.message)}}catch{el("allow").disabled=true}}
site();
