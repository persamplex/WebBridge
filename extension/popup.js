const el = id => document.getElementById(id);
function render(s) {
  el("status").textContent = s.status;
  el("client").textContent = s.clientName ? "Client: " + s.clientName : "";
  el("tabs").textContent = "Open browser tabs: " + s.tabCount;
  el("error").textContent = s.error || "";
}
async function send(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (response.error) el("error").textContent = response.error;
    if (response.state) render(response.state);
    return response;
  } catch (e) { el("error").textContent = e.message; }
}
el("connect").onclick = async () => {
  if (!el("key").value.trim()) { el("error").textContent = "Enter a connection key."; return; }
  await send({type:"connect",address:el("address").value.trim(),key:el("key").value.trim()});
  el("key").value = "";
};
el("disconnect").onclick = () => send({type:"disconnect"});
chrome.runtime.onMessage.addListener(m => { if (m.type === "state") render(m.state); });
send({type:"settings"}).then(r => { if (r?.address) el("address").value = r.address; });
