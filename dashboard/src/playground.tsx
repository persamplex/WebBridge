import {readApiJson} from "./api-response";
import React,{useEffect,useRef,useState} from "react";
import {t,lang,translateError} from "./i18n";

type Model={name:string;status:string;client_id:string;url:string;source_model?:string;account_profile?:boolean;workflows?:Record<string,{operation:string}[]>};
type Client={id:string;status:string;name:string};
type Turn={id:number;role:"user"|"assistant";text:string;state?:string;reasoning?:string;phase?:string;stop?:boolean;action?:string;step?:number;total?:number;operation?:string;stepStatus?:string;trace?:string[]};
const phaseLabel=(phase?:string)=>t(({queued:"Waiting in model queue…",preparing_input:"Finding message input…",input_ready:"Message inserted",preparing:"Preparing conversation…",repairing:"Repairing model response…",preparing_message:"Preparing message…",workflow:"Configuring website…",sending:"Sending message…",recovering:"Recovering website…",thinking:"Thinking…",responding:"Generating answer…",generating:"Website generating…",waiting:"Waiting for response…"} as Record<string,string>)[phase||""]||"Waiting for response…");
type Timing={first:number|null;total:number|null;chunks:number;chars?:number};
export function Playground({models,clients,initialModel,onModels,autoScroll}:{models:Model[];clients:Client[];initialModel:string;onModels:()=>void;autoScroll:boolean}){
 const ready=models.filter(m=>m.status==="ready");
 const [selected,setSelected]=useState(initialModel),[mode,setMode]=useState("configured"),[effort,setEffort]=useState(""),[prompt,setPrompt]=useState(""),[turns,setTurns]=useState<Turn[]>([]),[busy,setBusy]=useState(false),[failure,setFailure]=useState(""),[timing,setTiming]=useState<Timing>({first:null,total:null,chunks:0});
 const [configOpen,setConfigOpen]=useState(true),[following,setFollowing]=useState(true),[copied,setCopied]=useState<number|null>(null);
 const transcript=useRef<HTMLDivElement>(null),follow=useRef(true);
 const tr=(en:string,fa:string)=>lang==="fa"?fa:en;
 const conversation=useRef(crypto.randomUUID()),controller=useRef<AbortController|null>(null),seq=useRef(0),end=useRef<HTMLDivElement>(null);
 const chosen=ready.find(m=>m.name===selected),online=clients.some(c=>c.id===chosen?.client_id&&c.status==="connected");
 useEffect(()=>{if(!busy&&!ready.some(m=>m.name===selected))setSelected(ready[0]?.name||"")},[models,selected,busy]);
 useEffect(()=>()=>{controller.current?.abort()},[]);
 useEffect(()=>{if(autoScroll&&follow.current&&transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight},[turns,autoScroll]);
 function jump(){follow.current=true;setFollowing(true);if(transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight}
 useEffect(()=>{if(copied===null)return;const id=setTimeout(()=>setCopied(null),1500);return()=>clearTimeout(id)},[copied]);
 const efforts=Object.entries(chosen?.workflows||{}).filter(([name,steps])=>/^reasoning_(none|minimal|low|medium|high|xhigh)$/.test(name)&&steps.length&&["range","choose","verify"].includes(steps[steps.length-1].operation)).map(([name])=>name.slice(10));
 useEffect(()=>{if(effort&&!efforts.includes(effort))setEffort("")},[selected,models,effort]);
 const fmt=(n:number|null)=>n===null?"—":(n/1000).toLocaleString(lang==="fa"?"fa-IR":"en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" "+(lang==="fa"?t("seconds short"):"s");
 function update(id:number,patch:Partial<Turn>){setTurns(old=>old.map(x=>x.id===id?{...x,...patch}:x))}
 async function run(e:React.FormEvent){
   e.preventDefault();if(controller.current||!online||!chosen||!prompt.trim())return;
   const content=prompt.trim(),uid=++seq.current,aid=++seq.current,abort=new AbortController();
   controller.current=abort;follow.current=true;setFollowing(true);setBusy(true);setFailure("");setPrompt("");
   setTurns(old=>[...old,{id:uid,role:"user",text:content},{id:aid,role:"assistant",text:"",state:"running"}]);
   setTiming({first:null,total:null,chunks:0});
   const start=performance.now();let first:number|null=null,chunks=0,answer="",finished=false,done=false;
   try{
     const response=await fetch("./api/playground/chat",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:chosen.name,...(effort?{reasoning_effort:effort}:{}),messages:[{role:"user",content}],stream:true,webbridge:{conversation_id:conversation.current,new_chat:mode==="new",private_chat:mode==="private",history_mode:"append"}}),signal:abort.signal});
     if(!response.ok){const j=await readApiJson(response);throw Error(typeof j.detail==="string"?j.detail:JSON.stringify(j.detail))}
     if(!response.body)throw Error("No response stream");
     const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="";
     function consume(line:string){
       if(!line.startsWith("data:"))return;
       const data=line.slice(5).trim();if(data==="[DONE]"){done=true;return}
       const item=JSON.parse(data);
       if(item.error)throw Error(item.error.message||"Execution failed");
       if(item.webbridge_progress){
         const progress=item.webbridge_progress;
         setTurns(old=>old.map(turn=>{
           if(turn.id!==aid)return turn;
           const line=progress.phase==="workflow"?progress.action+" · "+progress.step+"/"+progress.total+" · "+progress.operation+" · "+t(progress.status):phaseLabel(progress.phase)+(progress.phase==="input_ready"&&Number.isFinite(progress.paste_ms)?" · "+progress.paste_ms+" ms paste / "+progress.elapsed_ms+" ms total":progress.phase==="waiting"&&Number.isFinite(progress.elapsed_ms)?" · "+progress.elapsed_ms+" ms":"");
           const trace=turn.trace||[];
           return {...turn,reasoning:progress.reasoning||turn.reasoning,phase:progress.phase,stop:progress.stop,action:progress.action,step:progress.step,total:progress.total,operation:progress.operation,stepStatus:progress.status,trace:trace[trace.length-1]===line?trace:[...trace,line].slice(-30)};
         }));return;
       }
       if(typeof item.webbridge_snapshot==="string"){
         answer=item.webbridge_snapshot;if(answer&&first===null)first=performance.now()-start;chunks++;update(aid,{text:answer});setTiming({first,total:null,chunks,chars:answer.length});return;
       }
       const choice=item.choices?.[0],text=choice?.delta?.content;
       if(typeof text==="string"&&text){if(first===null)first=performance.now()-start;chunks++;answer+=text;update(aid,{text:answer});setTiming({first,total:null,chunks,chars:answer.length})}
       if(choice?.finish_reason==="stop")finished=true;
     }
     try{
       while(true){const {value,done:eof}=await reader.read();buffer+=decoder.decode(value,{stream:!eof});const lines=buffer.split(/\r?\n/);buffer=lines.pop()||"";for(const line of lines)consume(line);if(eof){if(buffer.trim())consume(buffer);break}}
     }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
     if(!done||!finished)throw Error("Response stream ended before completion");
     update(aid,{state:"complete"});
   }catch(e){abort.abort();const cancelled=e instanceof Error&&e.name==="AbortError";setFailure(cancelled?t("Test stopped. WebBridge attempts to stop the website if a verified Stop control is available."):translateError(e));update(aid,{state:cancelled?"cancelled":"failed"})}
   finally{setTiming({first,total:performance.now()-start,chunks,chars:answer.length});controller.current=null;setBusy(false)}
 }
 return <div className="pg-layout">
   <section className="card pg-chat"><div className="pg-header"><div><span className="kicker">{t("LIVE MODEL TEST")}</span><h2>{t("Playground conversation")}</h2><p>{t("Messages go to the actual website through your connected browser.")}</p></div><button className="ghost small" disabled={busy||!turns.length} onClick={()=>{conversation.current=crypto.randomUUID();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}>{t("Start new conversation")}</button></div>
     <div ref={transcript} className="pg-transcript" aria-live="polite" onScroll={e=>{const el=e.currentTarget;const near=el.scrollHeight-el.scrollTop-el.clientHeight<48;follow.current=near;setFollowing(near)}}>{!turns.length?<div className="pg-empty"><div className="pg-emblem">⌘</div><h3>{t("Test your model")}</h3><p>{t("Select a ready model and send a message. The response will appear here as it is generated.")}</p><div className="pg-samples">{["Reply with exactly: PONG-842","Explain WebBridge in one sentence."].map((s,i)=><button className="ghost small" key={s} onClick={()=>setPrompt(s)}>{t(i===0?"Quick PONG test":"Short answer test")}</button>)}</div></div>:turns.map(turn=><div key={turn.id} className={"pg-turn "+turn.role}><div className="pg-turn-label">{t(turn.role==="user"?"You":"Assistant")}{turn.state==="running"&&<span className="pg-pulse"/>}</div>{turn.role==="assistant"&&turn.reasoning&&<details className="pg-reasoning" open={turn.state==="running"||undefined}><summary>{t("Visible reasoning")}</summary><div dir="auto">{turn.reasoning}</div></details>}{turn.state==="running"&&<div className="pg-progress"><span className="pg-pulse"/><span>{phaseLabel(turn.phase)}{turn.phase==="workflow"&&<small className="pg-action-detail" dir="ltr">{turn.action} · {turn.step}/{turn.total} · {turn.operation} · {t(turn.stepStatus||"")}</small>}</span>{turn.stop&&<small>{t("Stop detected")}</small>}</div>}{turn.role==="assistant"&&!!turn.trace?.length&&<details className="pg-execution"><summary>{t("Execution steps")}</summary><ol>{turn.trace.map((line,i)=><li key={i} dir="auto">{line}</li>)}</ol></details>}<div className="pg-text" dir="auto">{turn.text|| (turn.state==="running"?"":t("No response"))}</div>{turn.role==="assistant"&&turn.state!=="running"&&<div className="pg-turn-footer"><small className={"pg-state "+(turn.state||"")}>{t(turn.state==="complete"?"Completed":turn.state==="cancelled"?"Cancelled":"Errors")}</small>{turn.text&&<button className="ghost small" onClick={async()=>{try{await navigator.clipboard.writeText(turn.text);setCopied(turn.id)}catch{setFailure(tr("Clipboard unavailable","دسترسی به کلیپ‌بورد ممکن نیست"))}}}>{copied===turn.id?tr("Copied","کپی شد"):tr("Copy response","کپی پاسخ")}</button>}</div>}</div>)}<div ref={end}/></div>{!following&&<div className="pg-jump"><button className="ghost small" onClick={jump}>{tr("Jump to latest ↓","رفتن به آخرین پیام ↓")}</button></div>}
     {failure&&<div className="pg-error" role="alert">{failure}</div>}
     <form className="pg-composer" onSubmit={run}><textarea aria-label={t("Test message")} placeholder={t("Write a message to test the model…")} dir="auto" value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/><div className="pg-send"><span>{t("Enter to send · Shift+Enter for a new line")}</span>{busy?<button type="button" className="danger" onClick={()=>controller.current?.abort()}>■ {t("Stop test")}</button>:<button className="primary" disabled={!online||!prompt.trim()}>➤ {t("Send message")}</button>}</div></form>
   </section>
   <div className="pg-side"><section className="card"><div className="pg-config-head"><h3>{t("Test configuration")}</h3><button className="ghost small" aria-expanded={configOpen} onClick={()=>setConfigOpen(v=>!v)}>{configOpen?tr("Hide","جمع کردن"):tr("Show","نمایش")}</button></div><div hidden={!configOpen}><label htmlFor="pg-model">{t("Model")}</label><select id="pg-model" disabled={busy} value={selected} onChange={e=>{setSelected(e.target.value);conversation.current=crypto.randomUUID();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}><option value="">{t("Select model")}</option>{ready.map(m=><option key={m.name} value={m.name}>{m.name}{m.account_profile?" · "+t("Account profile"):" · "+t(m.source_model?"Execution profile":"Default account")}</option>)}</select>{chosen&&<div className="pg-connection"><i className={online?"up":""}/>{t(online?"Connected":"Offline")}<small dir="ltr">{chosen.url}</small></div>}{!ready.length&&<p className="pg-note">{t("No ready models. Validate a model in Studio first.")} <button className="ghost small" onClick={onModels}>{t("Web models")}</button></p>}
     <label htmlFor="pg-effort">{t("Reasoning effort")}</label><select id="pg-effort" disabled={busy} value={effort} onChange={e=>setEffort(e.target.value)}><option value="">{t("Website current setting")}</option>{efforts.map(level=><option key={level} value={level}>{t("Effort "+level)}</option>)}</select>{!efforts.length&&<p className="pg-note">{t("Record reasoning presets in Studio to enable this control.")}</p>}
     <label htmlFor="pg-mode">{t("Conversation mode")}</label><select id="pg-mode" disabled={busy} value={mode} onChange={e=>{setMode(e.target.value);conversation.current=crypto.randomUUID();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}><option value="configured">{t("Use model settings")}</option><option value="new">{t("New chat")}</option><option value="private">{t("Private chat")}</option></select><p className="pg-note">{t("Each conversation uses its own browser tab. Later messages reuse that tab. Private mode is initialized once. Starting a new conversation does not delete the previous one.")}</p>
   </div></section><section className="card pg-metrics"><h3>{t("Response timing")}</h3><div><span>{t("First response text")}</span><strong>{fmt(timing.first)}</strong></div><div><span>{t("Total duration")}</span><strong>{fmt(timing.total)}</strong></div><div><span>{t("Stream chunks")}</span><strong>{timing.chunks.toLocaleString(lang==="fa"?"fa-IR":"en-US")}</strong></div><div><span>{tr("Response characters","تعداد نویسه پاسخ")}</span><strong>{timing.chars?.toLocaleString()??"—"}</strong></div><div><span>{tr("Average chunks / sec","میانگین قطعه بر ثانیه")}</span><strong>{timing.total&&timing.first!==null&&timing.total>timing.first?(timing.chunks*1000/(timing.total-timing.first)).toFixed(1):"—"}</strong></div>{timing.total!==null&&timing.first!==null&&<section className="pg-timing-chart"><h4>{tr("Response timeline","زمان‌بندی پاسخ")}</h4><div className="pg-timing-track"><span style={{width:Math.min(100,timing.first/Math.max(1,timing.total)*100)+"%"}}/><span style={{flex:1}}/></div><div className="pg-timing-legend"><span>{tr("Wait for first text","انتظار اولین متن")} · {fmt(timing.first)}</span><span>{tr("After first text","پس از اولین متن")} · {fmt(Math.max(0,timing.total-timing.first))}</span></div></section>}<p className="pg-note">{t("Timing includes browser execution, network and completion detection.")}</p></section></div>
 </div>;
}
