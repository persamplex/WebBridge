let socket, timer, reconnectTimer, attempt = 0, generation = 0;
let state = {status: "offline", clientName: "", tabCount: 0};
const storage = chrome.storage.local;
const initialized = storage.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"});
function report(status, extra = {}) {
  state = {...state, status, ...extra};
  chrome.runtime.sendMessage({type: "state", state}).catch(() => {});
}
function stop() {
  generation++;
  clearInterval(timer); clearTimeout(reconnectTimer); reconnectTimer = undefined;
  if (socket) { const old = socket; socket = undefined; old.close(); }
}
function endpoint(address) {
  const u = new URL(address);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash) throw Error("Invalid server address");
  if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol === "http:" && local) u.protocol = "ws:";
  if (u.protocol !== "wss:" && !(local && u.protocol === "ws:")) throw Error("Use WSS for public connections");
  u.pathname = "/ws/browser";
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
    if (message.type === "auth_ok") {
      attempt = 0;
      report("connected", {clientName: message.client_name});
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
    }
  };
  ws.onclose = async (event) => {
    if (socket !== ws) return;
    socket = undefined;
    clearInterval(timer);
    if ([4001, 4003].includes(event.code)) {
      await storage.set({enabled:false});
      report("error", {error:"Connection replaced or key rejected. Reconnect manually.",clientName:""});
      return;
    }
    report("offline", {clientName:"", tabCount:0});
    const delay = Math.min(60000, 1000 * 2 ** Math.min(attempt++, 6)) * (0.8 + Math.random() * 0.4);
    reconnectTimer = setTimeout(() => { reconnectTimer = undefined; connect(); }, delay);
  };
  ws.onerror = () => { if (socket === ws) report("connecting", {error:"Connection interrupted"}); };
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  (async () => {
    await initialized;
    if (message.type === "connect") {
      endpoint(message.address);
      await storage.set({address:message.address,key:message.key,enabled:true});
      attempt = 0; await connect();
    } else if (message.type === "disconnect") {
      await storage.set({enabled:false}); stop(); report("offline",{clientName:"",tabCount:0,error:""});
    } else if (message.type === "settings") {
      const {address} = await storage.get("address"); return {state,address};
    }
    return {state};
  })().then(reply, e => reply({error:e.message}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === "reconnect" && !socket && !reconnectTimer) connect();
});
chrome.alarms.create("reconnect", {periodInMinutes: 1});
connect();
