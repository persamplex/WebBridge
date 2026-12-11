import {canonicalCatalog,configuredEfforts,type CatalogProfile} from "./model-catalog";
import {readApiJson} from "./api-response";
import React,{useEffect,useRef,useState} from "react";
import {t,lang,translateError} from "./i18n";

type Model=CatalogProfile&{source_model?:string;account_profile?:boolean};
type Client={id:string;status:string;name:string};
type Turn={id:number;model?:string;role:"user"|"assistant";text:string;state?:string;reasoning?:string;phase?:string;stop?:boolean;action?:string;step?:number;total?:number;operation?:string;stepStatus?:string;trace?:string[]};
const HANDOFF_LIMIT=1600;
const recognizableHandoffSecret=/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[^\s]+|\b(?:password|api[ _-]?key|access[ _-]?token)\s*[:=]\s*\S+|\b(?:sk-[a-zA-Z0-9_-]{16,}|wb_api_[a-zA-Z0-9_-]{12,}|AKIA[A-Z0-9]{16}|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)/i;
function draftHandoff(turns:Turn[],basis:string){
 const completed:{source:string;prompt:string;answer:string}[]=[];
 const excerpt=(value:string,n:number)=>value.length>n?value.slice(0,n-1)+"…":value;
 for(let index=turns.length-1;index>0&&completed.length<(basis?1:2);index--){
   const answer=turns[index],user=turns[index-1];
   if(answer.role==="assistant"&&answer.state==="complete"&&answer.model&&answer.text.trim()&&user.role==="user"&&user.model===answer.model&&!recognizableHandoffSecret.test(user.text+"\n"+answer.text)){
     if(completed.length&&completed[0].source!==answer.model)break;
     completed.push({source:answer.model,prompt:excerpt(user.text.trim(),230),answer:excerpt(answer.text.trim(),490)});
     index--;
   }
 }
 if(!completed.length)return null;
 return {source:completed[0].source,note:[...(basis?["Previously reviewed context: "+excerpt(basis,796)]:[]),...completed.reverse().map(x=>"User: "+x.prompt+"\nAssistant: "+x.answer)].join("\n\n").slice(0,HANDOFF_LIMIT)};
}
const phaseLabel=(phase?:string)=>t(({queued:"Waiting in model queue…",preparing_input:"Finding message input…",input_ready:"Message inserted",preparing:"Preparing conversation…",repairing:"Repairing model response…",preparing_message:"Preparing message…",workflow:"Configuring website…",sending:"Sending message…",recovering:"Recovering website…",thinking:"Thinking…",responding:"Generating answer…",generating:"Website generating…",waiting:"Waiting for response…"} as Record<string,string>)[phase||""]||"Waiting for response…");
type Timing={first:number|null;total:number|null;chunks:number;chars?:number};
export function Playground({models,clients,initialModel,onModels,autoScroll}:{models:Model[];clients:Client[];initialModel:string;onModels:()=>void;autoScroll:boolean}){
 const ready=canonicalCatalog(models).filter(m=>m.status==="ready");
 const [selected,setSelected]=useState(initialModel),[mode,setMode]=useState("configured"),[effort,setEffort]=useState(""),[prompt,setPrompt]=useState(""),[turns,setTurns]=useState<Turn[]>([]),[busy,setBusy]=useState(false),[failure,setFailure]=useState(""),[timing,setTiming]=useState<Timing>({first:null,total:null,chunks:0});
 const [configOpen,setConfigOpen]=useState(true),[following,setFollowing]=useState(true),[copied,setCopied]=useState<number|null>(null);
 const [handoffEnabled,setHandoffEnabled]=useState(false),[handoffNote,setHandoffNote]=useState(""),[handoffTarget,setHandoffTarget]=useState(""),[handoffBasis,setHandoffBasis]=useState("");
 const transcript=useRef<HTMLDivElement>(null),follow=useRef(true);
 const tr=(en:string,fa:string)=>lang==="fa"?fa:en;
 const conversation=useRef(crypto.randomUUID()),controller=useRef<AbortController|null>(null),seq=useRef(0),end=useRef<HTMLDivElement>(null);
 const chosen=ready.find(m=>m.name===selected),online=clients.some(c=>c.id===chosen?.client_id&&c.status==="connected");
 useEffect(()=>{if(!busy&&!ready.some(m=>m.name===selected))setSelected(ready.find(m=>m.profileName===selected)?.name||ready[0]?.name||"")},[models,selected,busy]);
 const handoffDraft=handoffEnabled&&mode==="new"?draftHandoff(turns,handoffBasis):null;
 const handoffChoices=ready.filter(m=>m.name!==handoffDraft?.source&&clients.some(c=>c.id===m.client_id&&c.status==="connected"));
 const handoffDestination=handoffChoices.find(m=>m.name===handoffTarget);
 function clearHandoff(){setHandoffEnabled(false);setHandoffNote("");setHandoffTarget("");setHandoffBasis("")}
 useEffect(()=>()=>{controller.current?.abort()},[]);
 useEffect(()=>{if(autoScroll&&follow.current&&transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight},[turns,autoScroll]);
 function jump(){follow.current=true;setFollowing(true);if(transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight}
 useEffect(()=>{if(copied===null)return;const id=setTimeout(()=>setCopied(null),1500);return()=>clearTimeout(id)},[copied]);
 const efforts=configuredEfforts(chosen?.workflows);
 useEffect(()=>{if(effort&&!efforts.includes(effort))setEffort("")},[selected,models,effort]);
 const fmt=(n:number|null)=>n===null?"—":(n/1000).toLocaleString(lang==="fa"?"fa-IR":"en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" "+(lang==="fa"?t("seconds short"):"s");
 function update(id:number,patch:Partial<Turn>){setTurns(old=>old.map(x=>x.id===id?{...x,...patch}:x))}
 async function run(e:React.FormEvent){e.preventDefault();if(chosen&&online)await send(chosen.name)}
 async function carry(){
   if(!handoffEnabled||mode!=="new"||!handoffDraft||!handoffDestination||!handoffNote.trim())return;
   let origin:string;
   try{origin=new URL(handoffDestination.url).origin;}catch{return;}
   await send(handoffDestination.name,{source:handoffDraft.source,note:handoffNote.trim(),origin});
 }
 async function send(model:string,handoff?:{source:string;note:string;origin:string}){
   if(controller.current||!prompt.trim())return;
   const content=prompt.trim(),uid=++seq.current,aid=++seq.current,abort=new AbortController();
   const targetConversation=handoff?crypto.randomUUID():conversation.current;
   if(handoff){setHandoffNote("");setHandoffTarget("");}
   controller.current=abort;follow.current=true;setFollowing(true);setBusy(true);setFailure("");setPrompt("");
   setTurns(old=>[...old,{id:uid,role:"user",text:content,model},{id:aid,role:"assistant",text:"",state:"running",model}]);
   setTiming({first:null,total:null,chunks:0});
   const start=performance.now();let first:number|null=null,chunks=0,answer="",finished=false,done=false;
   try{
     const body=handoff?{model,source_model:handoff.source,destination_origin:handoff.origin,conversation_id:targetConversation,note:handoff.note,prompt:content}:{model,...(effort?{reasoning_effort:effort}:{}),messages:[{role:"user",content}],stream:true,webbridge:{conversation_id:targetConversation,new_chat:mode==="new",private_chat:mode==="private",history_mode:"append"}};
     const response=await fetch(handoff?"./api/playground/handoff":"./api/playground/chat",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:abort.signal});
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
     if(handoff){
       // A verified transfer advances the logical conversation. A failed
       // transfer leaves its source and last reviewed context unchanged.
       conversation.current=targetConversation;setSelected(model);setEffort("");setHandoffBasis(handoff.note);
       setTurns(old=>old.filter(x=>x.id===uid||x.id===aid).map(x=>x.id===aid?{...x,state:"complete"}:x));
     }else update(aid,{state:"complete"});
   }catch(e){abort.abort();const cancelled=e instanceof Error&&e.name==="AbortError";setFailure(handoff?tr("Handoff not confirmed. Check the destination site before sending again; WebBridge will not retry automatically.","انتقال تأیید نشد. قبل از ارسال دوباره، سایت مقصد را بررسی کن؛ وب‌بریج خودکار دوباره نمی‌فرستد.")+" "+(cancelled?"":translateError(e)):cancelled?t("Test stopped. WebBridge attempts to stop the website if a verified Stop control is available."):translateError(e));update(aid,{state:cancelled?"cancelled":"failed"})}
   finally{setTiming({first,total:performance.now()-start,chunks,chars:answer.length});controller.current=null;setBusy(false)}
 }
 return <div className="pg-layout">
   <section className="card pg-chat"><div className="pg-header"><div><span className="kicker">{t("LIVE MODEL TEST")}</span><h2>{t("Playground conversation")}</h2><p>{t("Messages go to the actual website through your connected browser.")}</p></div><button className="ghost small" disabled={busy||!turns.length} onClick={()=>{conversation.current=crypto.randomUUID();clearHandoff();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}>{t("Start new conversation")}</button></div>
     <div ref={transcript} className="pg-transcript" aria-live="polite" onScroll={e=>{const el=e.currentTarget;const near=el.scrollHeight-el.scrollTop-el.clientHeight<48;follow.current=near;setFollowing(near)}}>{!turns.length?<div className="pg-empty"><div className="pg-emblem">⌘</div><h3>{t("Test your model")}</h3><p>{t("Select a ready model and send a message. The response will appear here as it is generated.")}</p><div className="pg-samples">{["Reply with exactly: PONG-842","Explain WebBridge in one sentence."].map((s,i)=><button className="ghost small" key={s} onClick={()=>setPrompt(s)}>{t(i===0?"Quick PONG test":"Short answer test")}</button>)}</div></div>:turns.map(turn=><div key={turn.id} className={"pg-turn "+turn.role}><div className="pg-turn-label">{t(turn.role==="user"?"You":"Assistant")}{turn.state==="running"&&<span className="pg-pulse"/>}</div>{turn.role==="assistant"&&turn.reasoning&&<details className="pg-reasoning" open={turn.state==="running"||undefined}><summary>{t("Visible reasoning")}</summary><div dir="auto">{turn.reasoning}</div></details>}{turn.state==="running"&&<div className="pg-progress"><span className="pg-pulse"/><span>{phaseLabel(turn.phase)}{turn.phase==="workflow"&&<small className="pg-action-detail" dir="ltr">{turn.action} · {turn.step}/{turn.total} · {turn.operation} · {t(turn.stepStatus||"")}</small>}</span>{turn.stop&&<small>{t("Stop detected")}</small>}</div>}{turn.role==="assistant"&&!!turn.trace?.length&&<details className="pg-execution"><summary>{t("Execution steps")}</summary><ol>{turn.trace.map((line,i)=><li key={i} dir="auto">{line}</li>)}</ol></details>}<div className="pg-text" dir="auto">{turn.text|| (turn.state==="running"?"":t("No response"))}</div>{turn.role==="assistant"&&turn.state!=="running"&&<div className="pg-turn-footer"><small className={"pg-state "+(turn.state||"")}>{t(turn.state==="complete"?"Completed":turn.state==="cancelled"?"Cancelled":"Errors")}</small>{turn.text&&<button className="ghost small" onClick={async()=>{try{await navigator.clipboard.writeText(turn.text);setCopied(turn.id)}catch{setFailure(tr("Clipboard unavailable","دسترسی به کلیپ‌بورد ممکن نیست"))}}}>{copied===turn.id?tr("Copied","کپی شد"):tr("Copy response","کپی پاسخ")}</button>}</div>}</div>)}<div ref={end}/></div>{!following&&<div className="pg-jump"><button className="ghost small" onClick={jump}>{tr("Jump to latest ↓","رفتن به آخرین پیام ↓")}</button></div>}
     {failure&&<div className="pg-error" role="alert">{failure}</div>}
     <form className="pg-composer" onSubmit={run}><textarea aria-label={t("Test message")} placeholder={t("Write a message to test the model…")} dir="auto" value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/><div className="pg-send"><span>{t("Enter to send · Shift+Enter for a new line")}</span>{busy?<button type="button" className="danger" onClick={()=>controller.current?.abort()}>■ {t("Stop test")}</button>:<button className="primary" disabled={!online||!prompt.trim()}>➤ {t("Send message")}</button>}</div></form>
   </section>
   <div className="pg-side"><section className="card"><div className="pg-config-head"><h3>{t("Test configuration")}</h3><button className="ghost small" aria-expanded={configOpen} onClick={()=>setConfigOpen(v=>!v)}>{configOpen?tr("Hide","جمع کردن"):tr("Show","نمایش")}</button></div><div hidden={!configOpen}><label htmlFor="pg-model">{t("Model")}</label><select id="pg-model" disabled={busy} value={selected} onChange={e=>{setSelected(e.target.value);conversation.current=crypto.randomUUID();clearHandoff();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}><option value="">{t("Select model")}</option>{ready.map(m=><option key={m.name} value={m.name}>{m.label}{m.account_profile?" · "+t("Account profile"):" · "+t(m.source_model?"Execution profile":"Default account")}</option>)}</select>{chosen&&<div className="pg-connection"><i className={online?"up":""}/>{t(online?"Connected":"Offline")}<small dir="ltr">{chosen.url}</small></div>}{!ready.length&&<p className="pg-note">{t("No ready models. Validate a model in Studio first.")} <button className="ghost small" onClick={onModels}>{t("Web models")}</button></p>}
     <label htmlFor="pg-effort">{t("Reasoning effort")}</label><select id="pg-effort" disabled={busy} value={effort} onChange={e=>setEffort(e.target.value)}><option value="">{t("Website current setting")}</option>{efforts.map(level=><option key={level} value={level}>{t("Effort "+level)}</option>)}</select>{!efforts.length&&<p className="pg-note">{t("Record reasoning presets in Studio to enable this control.")}</p>}
     <label htmlFor="pg-mode">{t("Conversation mode")}</label><select id="pg-mode" disabled={busy} value={mode} onChange={e=>{setMode(e.target.value);conversation.current=crypto.randomUUID();clearHandoff();setTurns([]);setFailure("");setTiming({first:null,total:null,chunks:0})}}><option value="configured">{t("Use model settings")}</option><option value="new">{t("New chat")}</option><option value="private">{t("Private chat")}</option></select><p className="pg-note">{t("Each conversation uses its own browser tab. Later messages reuse that tab. Private mode is initialized once. Starting a new conversation does not delete the previous one.")}</p>
   </div></section>
   <section className="card" aria-labelledby="pg-handoff-title">
     <h3 id="pg-handoff-title">{tr("Conversation memory","حافظهٔ گفتگو")}</h3>
     <label><input type="checkbox" checked={handoffEnabled} disabled={busy||mode!=="new"} onChange={e=>{if(e.target.checked)setHandoffEnabled(true);else clearHandoff()}}/> {tr("Enable for this conversation","برای این گفتگو روشن کن")}</label>
     <p className="pg-note">{mode!=="new"?tr("Use New chat to enable memory. Configured and private chats stay separate.","برای استفاده، حالت «گفتگوی جدید» را انتخاب کن. گفتگوهای خصوصی یا مبتنی بر تنظیمات مدل جدا می‌مانند."):tr("The draft and last reviewed note stay on this page. Turn memory off to clear them. Every transfer needs a freshly reviewed note and destination.","پیش‌نویس و آخرین یادداشت مرورشده فقط در همین صفحه می‌مانند. با خاموش‌کردن حافظه پاک می‌شوند. برای هر انتقال دوباره یادداشت را مرور و مقصد را انتخاب کن.")}</p>
     {handoffEnabled&&!handoffDraft&&<p className="pg-note">{tr("Complete a turn first, then make a short note for a different model.","اول یک رفت‌وبرگشت کامل انجام بده، بعد برای مدل بعدی یادداشت کوتاه بساز.")}</p>}
     {handoffEnabled&&handoffDraft&&<>
       <button type="button" className="ghost small" disabled={busy} onClick={()=>setHandoffNote(handoffDraft.note)}>{tr("Draft from completed turns","پیش‌نویس از پیام‌های کامل")}</button>
       <label htmlFor="pg-handoff-note">{tr("Review and edit what the next model will see","متنی را که مدل بعدی می‌بیند مرور و ویرایش کن")}</label>
       <textarea id="pg-handoff-note" dir="auto" rows={6} maxLength={HANDOFF_LIMIT} disabled={busy} value={handoffNote} onChange={e=>setHandoffNote(e.target.value)}/>
       <small>{handoffNote.length} / {HANDOFF_LIMIT}</small>{recognizableHandoffSecret.test(handoffNote)&&<p role="alert">{tr("Remove credentials from the note before sending.","قبل از ارسال، اطلاعات ورود را از یادداشت حذف کن.")}</p>}
       <label htmlFor="pg-handoff-model">{tr("Destination model","مدل مقصد")}</label>
       <select id="pg-handoff-model" disabled={busy} value={handoffTarget} onChange={e=>setHandoffTarget(e.target.value)}><option value="">{tr("Select a ready model","یک مدل آماده انتخاب کن")}</option>{handoffChoices.map(m=><option key={m.name} value={m.name}>{m.label}</option>)}</select>
       {handoffDestination&&<p className="pg-note" dir="ltr">{handoffDestination.url}</p>}
       <p className="pg-note">{tr("Write a new request in the message box, then continue here. Only the reviewed note and that new request go to the selected site. Remove secrets before sending.","در کادر پیام یک درخواست جدید بنویس، بعد از همین‌جا ادامه بده. فقط یادداشت مرورشده و درخواست جدید به سایت انتخابی می‌روند. قبل از ارسال، اطلاعات محرمانه را پاک کن.")}</p>
       <button type="button" className="primary" disabled={busy||!handoffNote.trim()||recognizableHandoffSecret.test(handoffNote)||!handoffDestination||!prompt.trim()} onClick={()=>void carry()}>{handoffDestination?tr("Continue with note → ","ادامه با یادداشت ← ")+handoffDestination.label:tr("Continue with note","ادامه با یادداشت")}</button>
     </>}
   </section><section className="card pg-metrics"><h3>{t("Response timing")}</h3><div><span>{t("First response text")}</span><strong>{fmt(timing.first)}</strong></div><div><span>{t("Total duration")}</span><strong>{fmt(timing.total)}</strong></div><div><span>{t("Stream chunks")}</span><strong>{timing.chunks.toLocaleString(lang==="fa"?"fa-IR":"en-US")}</strong></div><div><span>{tr("Response characters","تعداد نویسه پاسخ")}</span><strong>{timing.chars?.toLocaleString()??"—"}</strong></div><div><span>{tr("Average chunks / sec","میانگین قطعه بر ثانیه")}</span><strong>{timing.total&&timing.first!==null&&timing.total>timing.first?(timing.chunks*1000/(timing.total-timing.first)).toFixed(1):"—"}</strong></div>{timing.total!==null&&timing.first!==null&&<section className="pg-timing-chart"><h4>{tr("Response timeline","زمان‌بندی پاسخ")}</h4><div className="pg-timing-track"><span style={{width:Math.min(100,timing.first/Math.max(1,timing.total)*100)+"%"}}/><span style={{flex:1}}/></div><div className="pg-timing-legend"><span>{tr("Wait for first text","انتظار اولین متن")} · {fmt(timing.first)}</span><span>{tr("After first text","پس از اولین متن")} · {fmt(Math.max(0,timing.total-timing.first))}</span></div></section>}<p className="pg-note">{t("Timing includes browser execution, network and completion detection.")}</p></section></div>
 </div>;
}
