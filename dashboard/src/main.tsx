import React, {useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import "./style.css";

type Client = {id:string;name:string;status:"connected"|"offline"|"revoked";last_connected_at:string|null;last_heartbeat:string|null;tab_count:number;browser_version:string|null;extension_version:string|null};
function App(){
 const [token,setToken]=useState(""), [entry,setEntry]=useState(""), [name,setName]=useState("");
 const [clients,setClients]=useState<Client[]>([]), [key,setKey]=useState(""), [error,setError]=useState(""), [busy,setBusy]=useState(false);
 const [dark,setDark]=useState(true);
 async function api(path:string, method="GET", body?:unknown, auth=token){
   const response=await fetch(path,{method,headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
   if(!response.ok) throw Error("Request failed ("+response.status+")");
   return response.json();
 }
 async function refresh(auth=token){try{setClients(await api("/api/clients","GET",undefined,auth));setError("");}catch(e){setError(String(e));}}
 useEffect(()=>{if(token) void refresh(token);},[token]);
 async function mutate(path:string,body?:unknown){
   setBusy(true);setError("");setKey("");
   try{const result=await api(path,"POST",body);if(result.key)setKey(result.key);setName("");await refresh();}
   catch(e){setError(String(e));}finally{setBusy(false);}
 }
 return <div className={dark?"shell dark":"shell"}>
   <aside><h1>WebBridge</h1><small>CONTROL PLANE · 0.1</small><nav>Browser clients</nav><button onClick={()=>setDark(!dark)}>Toggle theme</button></aside>
   <main><header><div><p className="eyebrow">FOUNDATION / CLIENT MANAGEMENT</p><h2>Browser clients</h2><p>Register and monitor authenticated Chrome connections.</p></div>{token&&<button onClick={()=>{setToken("");setEntry("");setClients([]);setKey("");setError("");}}>Sign out</button>}</header>
   {error&&<p role="alert" className="error">{error}</p>}
   {!token?<form className="card" onSubmit={e=>{e.preventDefault();setToken(entry);setEntry("");}}><h3>Administrator access</h3><label>Administrator token<input type="password" required value={entry} onChange={e=>setEntry(e.target.value)}/></label><button>Connect</button></form>:<>
   <section className="stats">{[["Registered",clients.length],["Connected",clients.filter(c=>c.status==="connected").length],["Open tabs",clients.reduce((n,c)=>n+c.tab_count,0)]].map(([label,n])=><div className="card" key={label}><p>{label}</p><strong>{n}</strong></div>)}</section>
   <form className="card row" onSubmit={e=>{e.preventDefault();void mutate("/api/clients",{name});}}><label>New client name<input required maxLength={120} value={name} onChange={e=>setName(e.target.value)} placeholder="Home Chrome"/></label><button disabled={busy}>Generate key</button></form>
   {key&&<div className="card"><h3>Connection key</h3><p>Copy now. The server will not display this key again.</p><code>{key}</code><div className="row"><button onClick={()=>navigator.clipboard.writeText(key).catch(e=>setError(String(e)))}>Copy</button><button onClick={()=>setKey("")}>Dismiss</button></div></div>}
   <section className="card"><div className="row"><h3>Registered clients</h3><button onClick={()=>void refresh()}>Refresh</button></div><div className="table"><table><thead><tr>{["Client","Status","Tabs","Last heartbeat","Last connected","Extension","Actions"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{clients.map(c=><tr key={c.id}><td><b>{c.name}</b><small>{c.id}</small></td><td>{c.status}</td><td>{c.tab_count}</td><td>{c.last_heartbeat?new Date(c.last_heartbeat).toLocaleString():"—"}</td><td>{c.last_connected_at?new Date(c.last_connected_at).toLocaleString():"—"}</td><td>{c.extension_version||"—"}</td><td><button disabled={busy} onClick={()=>{if(confirm("Rotate key and disconnect this client?"))void mutate("/api/clients/"+c.id+"/rotate");}}>Rotate</button> <button disabled={busy||c.status==="revoked"} onClick={()=>{if(confirm("Revoke this client?"))void mutate("/api/clients/"+c.id+"/revoke");}}>Revoke</button></td></tr>)}</tbody></table>{!clients.length&&<p>No browser clients registered.</p>}</div></section>
   </>}
   </main></div>
}
createRoot(document.getElementById("root")!).render(<App/>);
