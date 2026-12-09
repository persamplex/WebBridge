import React,{useEffect,useState} from "react";
import {t,translateError} from "./i18n";

type Recovery={enabled:boolean;on_send_failure:boolean;on_response_failure:boolean;no_response_seconds:number;steps:string[]};
type Model={name:string;url:string;profile:string;source_model?:string;client_id:string;status:string;recovery?:Recovery;version:number;tab_id?:number};
type Client={id:string;name:string;status:string};
const defaults=():Recovery=>({enabled:false,on_send_failure:true,on_response_failure:true,no_response_seconds:55,steps:["reload"]});
const actions=[["reload","Reload current page"],["home","Return to Home URL"],["clear_site_data","Clear cookies and site data"]] as const;
export function Profiles({models,clients,refresh,openModel}:{models:Model[];clients:Client[];refresh:()=>Promise<void>;openModel:(name:string)=>void}){
 const [selected,setSelected]=useState(""),[source,setSource]=useState(""),[newName,setNewName]=useState(""),[client,setClient]=useState(""),[config,setConfig]=useState<Recovery>(defaults),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const current=models.find(m=>m.name===selected);
 useEffect(()=>{if(!models.some(m=>m.name===selected))setSelected(models[0]?.name||"");if(!models.some(m=>m.name===source))setSource(models[0]?.name||"")},[models,selected,source]);
 useEffect(()=>{if(current)setConfig(current.recovery?{...defaults(),...current.recovery,steps:[...current.recovery.steps]}:defaults())},[selected,current?.version]);
 useEffect(()=>{if(!clients.some(c=>c.id===client&&c.status==="connected"))setClient(clients.find(c=>c.status==="connected")?.id||"")},[clients,client]);
 async function call(path:string,method:string,body:unknown){const r=await fetch("./api/"+path,{method,credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw Error(typeof j.detail==="string"?j.detail:JSON.stringify(j.detail));return j}
 async function save(e:React.FormEvent){e.preventDefault();if(!current||busy||!config.steps.length)return;
   if(config.enabled&&config.steps.includes("clear_site_data")&&!confirm(t("Allow recovery to clear this website’s cookies and data? This may sign you out and affect other tabs.")))return;
   setBusy(true);setError("");setNotice("");
   try{await call("models/"+encodeURIComponent(current.name)+"/recovery","PUT",config);await refresh();setNotice(t("Recovery settings saved"))}catch(e){setError(translateError(e))}finally{setBusy(false)}
 }
 async function clone(e:React.FormEvent){e.preventDefault();if(busy||!source||!client)return;setBusy(true);setError("");setNotice("");
   try{const m=await call("models/"+encodeURIComponent(source)+"/profiles","POST",{name:newName.trim(),client_id:client});setNewName("");await refresh();setSelected(m.name);setNotice(t("Profile created. Open its tab and validate it in Studio."))}catch(e){setError(translateError(e))}finally{setBusy(false)}
 }
 function move(index:number,offset:number){setConfig(old=>{const steps=[...old.steps],other=index+offset;if(other<0||other>=steps.length)return old;[steps[index],steps[other]]=[steps[other],steps[index]];return {...old,steps}})}
 return <div className="profiles-page">
   <div className="profiles-intro card"><h2>{t("Browser execution profiles")}</h2><p>{t("Each profile has its own model ID, browser tab, mappings, actions and recovery policy. For separate cookies and accounts, connect a separate Chrome profile as another browser client.")}</p></div>
   {(notice||error)&&<div className={error?"profile-error":"profile-notice"} role="status">{error||notice}</div>}
   <div className="profiles-grid"><section className="card"><h3>{t("Profiles")}</h3><div className="profiles-list">{models.map(m=><button type="button" className={"profile-row "+(selected===m.name?"active":"")} key={m.name} onClick={()=>{setSelected(m.name);setNotice("");setError("")}}><div><strong dir="ltr">{m.name}</strong><small>{clients.find(c=>c.id===m.client_id)?.name||t("Unknown client")}</small><small dir="ltr">{m.url}</small></div><div className="profile-status"><span className={"badge "+m.status}><i/>{t(m.status)}</span><small>{t(m.recovery?.enabled?"Recovery on":"Recovery off")}</small></div></button>)}{!models.length&&<p>{t("No models yet")}</p>}</div>
     <form onSubmit={clone} className="profile-form"><h3>{t("Create profile from model")}</h3><label>{t("Source model")}</label><select value={source} onChange={e=>setSource(e.target.value)}>{models.map(m=><option key={m.name} value={m.name}>{m.name}</option>)}</select><label>{t("New profile ID")}</label><input dir="ltr" value={newName} onChange={e=>setNewName(e.target.value)} placeholder="ecogpt-work" pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,59}" required/><label>{t("Browser client")}</label><select value={client} onChange={e=>setClient(e.target.value)}>{clients.filter(c=>c.status==="connected").map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><p className="profile-note">{t("Copies model settings, not cookies, login data or conversations. The new profile must be validated.")}</p><button className="primary" disabled={busy||!source||!client||!newName.trim()}>{t("Create profile")}</button></form>
   </section>
   <section className="card"><div className="profile-detail-head"><div><h3>{t("Automatic error recovery")}</h3><p className="profile-note" dir="ltr">{current?.name||"—"}</p></div>{current&&<button className="ghost small" onClick={()=>openModel(current.name)}>{t("Manage model")}</button>}</div>
    {current?<form onSubmit={save} className="profile-form"><label className="profile-toggle"><input type="checkbox" checked={config.enabled} onChange={e=>setConfig({...config,enabled:e.target.checked})}/><span><b>{t("Enable automatic recovery")}</b><small>{t("Runs once after a matching failure, with a 60-second cooldown per website.")}</small></span></label>
    <div className="recovery-options"><label><input type="checkbox" checked={config.on_send_failure} onChange={e=>setConfig({...config,on_send_failure:e.target.checked})}/>{t("Message could not be sent")}</label><label><input type="checkbox" checked={config.on_response_failure} onChange={e=>setConfig({...config,on_response_failure:e.target.checked})}/>{t("Response missing or timed out")}</label></div>
    <label>{t("No-response timeout (seconds)")}</label><input type="number" min={10} max={90} required value={config.no_response_seconds} onChange={e=>setConfig({...config,no_response_seconds:Number(e.target.value)})}/>
    <h4>{t("Recovery sequence")}</h4><p className="profile-note">{t("Choose and reorder the actions. They run in this order.")}</p>
    <div className="recovery-sequence">{config.steps.map((step,i)=><div key={step} className="recovery-step"><span className="step-num">{i+1}</span><b>{t(actions.find(a=>a[0]===step)?.[1]||step)}</b><button type="button" className="ghost small" aria-label={t("Move up")} disabled={i===0} onClick={()=>move(i,-1)}>↑</button><button type="button" className="ghost small" aria-label={t("Move down")} disabled={i===config.steps.length-1} onClick={()=>move(i,1)}>↓</button><button type="button" className="danger small" onClick={()=>setConfig({...config,steps:config.steps.filter(x=>x!==step)})}>{t("Remove")}</button></div>)}</div>
    <div className="recovery-add">{actions.filter(([id])=>!config.steps.includes(id)).map(([id,label])=><button type="button" className="ghost small" key={id} onClick={()=>setConfig({...config,steps:[...config.steps,id]})}>＋ {t(label)}</button>)}</div>
    {config.steps.includes("clear_site_data")&&<div className="profile-warning"><b>{t("Site data deletion")}</b><p>{t("Requires local approval in the extension on this website. Cookies may be shared across subdomains; other tabs may be signed out. The page returns to its Home URL after clearing data.")}</p></div>}
    <p className="profile-note">{t("The failed request is not automatically resent. Recovery prepares the site for the next request. Validation does not trigger deletion.")}</p><button className="primary" disabled={busy||!config.steps.length||(config.enabled&&!config.on_send_failure&&!config.on_response_failure)}>{t("Save recovery settings")}</button></form>:<p>{t("Select a saved model")}</p>}
   </section></div>
 </div>;
}
