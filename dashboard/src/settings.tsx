import React,{useEffect,useState,useCallback,useRef} from "react";
import {readApiJson} from "./api-response";
import {lang} from "./i18n";

export const defaults={animations:true,autoRefresh:true,compact:false,charts:true,autoScroll:true,tooltips:true,scrollbars:false};
export type Preferences=typeof defaults;
export function loadPreferences():Preferences{try{const raw=JSON.parse(localStorage.getItem("wb_preferences")||"{}");return Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,typeof raw?.[k]==="boolean"?raw[k]:v])) as Preferences}catch{return {...defaults}}}
const tr=(en:string,fa:string)=>lang==="fa"?fa:en;
type Section="appearance"|"behavior"|"browser"|"api";
type Option={id:keyof Preferences;section:Section;en:string;fa:string;desc:string;descFa:string};
const options:Option[]=[
 {id:"animations",section:"appearance",en:"Interface animations",fa:"انیمیشن‌های رابط",desc:"Smooth transitions between pages and controls.",descFa:"حرکت نرم هنگام تغییر صفحات و کنترل‌ها."},
 {id:"compact",section:"appearance",en:"Compact layout",fa:"چیدمان فشرده",desc:"Reduce spacing to fit more information on screen.",descFa:"کاهش فاصله‌ها برای نمایش اطلاعات بیشتر."},
 {id:"tooltips",section:"appearance",en:"Sidebar tooltips",fa:"راهنمای منو",desc:"Show navigation labels when hovering over icons.",descFa:"نمایش نام گزینه‌ها با نگه داشتن نشانگر روی آیکون."},
 {id:"scrollbars",section:"appearance",en:"Navigation scrollbar",fa:"اسکرول‌بار منو",desc:"Show a thin scrollbar in the sidebar.",descFa:"نمایش نوار پیمایش ظریف در منوی کناری."},
 {id:"autoRefresh",section:"behavior",en:"Automatic refresh",fa:"به‌روزرسانی خودکار",desc:"Refresh workspace data every five seconds while the dashboard is visible.",descFa:"به‌روزرسانی اطلاعات هر پنج ثانیه هنگام مشاهده پنل."},
 {id:"charts",section:"behavior",en:"Overview analytics shortcut",fa:"میانبر تحلیل در داشبورد",desc:"Show a small performance summary on Overview. The Charts page remains available.",descFa:"نمایش خلاصه عملکرد در نمای کلی؛ صفحه نمودارها همیشه در دسترس است."},
 {id:"autoScroll",section:"behavior",en:"Playground auto-scroll",fa:"اسکرول خودکار Playground",desc:"Follow incoming responses while streaming.",descFa:"دنبال کردن متن پاسخ هنگام استریم."}
];
const sections:{id:Section;en:string;fa:string;desc:string;descFa:string}[]=[
 {id:"appearance",en:"Appearance",fa:"ظاهر",desc:"Theme, layout and navigation",descFa:"پوسته، چیدمان و منو"},
 {id:"behavior",en:"Dashboard behavior",fa:"رفتار داشبورد",desc:"Refresh, overview and Playground",descFa:"به‌روزرسانی، نمای کلی و Playground"},
 {id:"browser",en:"Browser execution",fa:"اجرای مرورگر",desc:"Ready tabs and execution resources",descFa:"تب‌های آماده و منابع اجرا"},
 {id:"api",en:"API & context",fa:"API و کانتکست",desc:"Request size and conversation history",descFa:"حجم درخواست و تاریخچه گفتگو"}
];
function SettingIcon({id}:{id:Section|"search"}){
 return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{id==="appearance"?<><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></>:id==="behavior"?<><path d="M4 12h4l3-7 3 14 3-7h3"/></>:id==="browser"?<><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18m-14-2h.1m3 0h.1"/></>:id==="api"?<><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/></>:<><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></>}</svg>
}
function SwitchRow({label,description,checked,disabled,onChange,status}:{label:string;description:string;checked:boolean;disabled?:boolean;onChange:(v:boolean)=>void;status?:string}){
 return <label className="setting-row"><span><b>{label}</b><small>{description}</small></span><span className="setting-control"><span className="setting-value" aria-hidden>{status||(checked?tr("On","روشن"):tr("Off","خاموش"))}</span><input className="wb-switch" type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/></span></label>
}
async function settingsApi<T>(path:string,method="GET",body?:unknown):Promise<T>{
 const r=await fetch("./api/settings/"+path,{method,credentials:"same-origin",headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 const j=await readApiJson(r);if(!r.ok)throw Error(typeof j.detail==="string"?j.detail:JSON.stringify(j.detail));return j as T;
}
type Limits={max_messages:number;max_input_chars:number;auto_compact:boolean;overflow_budget:number};
const recommended:Limits={max_messages:1000,max_input_chars:1000000,overflow_budget:50000,auto_compact:true};
const limitFields:{id:Exclude<keyof Limits,"auto_compact">;en:string;fa:string;desc:string;descFa:string;min:number;max:number;unit:string;unitFa:string}[]=[
 {id:"max_messages",en:"Maximum messages",fa:"حداکثر تعداد پیام‌ها",desc:"Reject incoming requests containing more messages than this limit.",descFa:"درخواست‌های دارای تعداد پیام بیشتر از این سقف رد می‌شوند.",min:100,max:10000,unit:"messages",unitFa:"پیام"},
 {id:"max_input_chars",en:"Incoming history size",fa:"حداکثر حجم تاریخچه ورودی",desc:"Maximum serialized message history size accepted by the API.",descFa:"حداکثر حجم تاریخچه سریال‌شده پیام‌ها که API می‌پذیرد.",min:200000,max:4000000,unit:"UTF-16 units",unitFa:"واحد UTF-16"},
 {id:"overflow_budget",en:"Automatic context budget",fa:"بودجه کانتکست خودکار",desc:"Target history size when automatic compaction is applied.",descFa:"حجم هدف تاریخچه هنگام اجرای فشرده‌سازی خودکار.",min:2048,max:200000,unit:"UTF-16 units",unitFa:"واحد UTF-16"}
];
const format=(n:number)=>n.toLocaleString(lang==="fa"?"fa-IR":"en-US");
const matches=(q:string,...parts:string[])=>!q||parts.join(" ").toLowerCase().includes(q);
export function Settings({prefs,onChange,dark,setDark,onNavigate,onGuard,askConfirm}:{prefs:Preferences;onChange:(v:Preferences)=>void;dark:boolean;setDark:(v:boolean)=>void;onNavigate:(page:string)=>void;onGuard:(dirty:boolean,busy:boolean)=>void;askConfirm:(message:string)=>Promise<boolean>}){
 const [section,setSection]=useState<Section>("appearance"),[query,setQuery]=useState("");
 const [idle,setIdle]=useState<boolean|null>(null),[idleBusy,setIdleBusy]=useState(false),[idleLoading,setIdleLoading]=useState(false),[idleError,setIdleError]=useState(""),[idleNotice,setIdleNotice]=useState("");
 const [cfg,setCfg]=useState<Limits|null>(null),[saved,setSaved]=useState<Limits|null>(null),[limitsBusy,setLimitsBusy]=useState(false),[limitsLoading,setLimitsLoading]=useState(false),[limitsError,setLimitsError]=useState(""),[limitsNotice,setLimitsNotice]=useState("");
 const [localNotice,setLocalNotice]=useState("");
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 const dirty=!!cfg&&!!saved&&Object.keys(recommended).some(k=>cfg[k as keyof Limits]!==saved[k as keyof Limits]);
 const busy=idleBusy||limitsBusy;
 const invalid=!!cfg&&limitFields.some(f=>!Number.isInteger(cfg[f.id])||cfg[f.id]<f.min||cfg[f.id]>f.max);
 useEffect(()=>{onGuard(dirty,busy);return()=>onGuard(false,false)},[dirty,busy,onGuard]);
 useEffect(()=>{const guard=(e:BeforeUnloadEvent)=>{if(dirty||busy){e.preventDefault();e.returnValue=""}};window.addEventListener("beforeunload",guard);return()=>window.removeEventListener("beforeunload",guard)},[dirty,busy]);
 const loadIdle=useCallback(async()=>{setIdleLoading(true);setIdleError("");setIdleNotice("");try{const x=await settingsApi<{enabled:boolean}>("idle-page");if(mounted.current)setIdle(x.enabled)}catch(e){if(mounted.current)setIdleError(String(e))}finally{if(mounted.current)setIdleLoading(false)}},[]);
 const loadLimits=useCallback(async()=>{setLimitsLoading(true);setLimitsError("");setLimitsNotice("");try{const x=await settingsApi<Limits>("request-limits");if(mounted.current){setCfg(x);setSaved(x)}}catch(e){if(mounted.current)setLimitsError(String(e))}finally{if(mounted.current)setLimitsLoading(false)}},[]);
 useEffect(()=>{if(section==="browser"&&idle===null&&!idleLoading&&!idleError)void loadIdle();if(section==="api"&&cfg===null&&!limitsLoading&&!limitsError)void loadLimits()},[section,idle,cfg,idleLoading,limitsLoading,idleError,limitsError,loadIdle,loadLimits]);
 const q=query.trim().toLowerCase();
 useEffect(()=>{if(q&&idle===null&&!idleLoading&&!idleError)void loadIdle();if(q&&cfg===null&&!limitsLoading&&!limitsError)void loadLimits()},[q,idle,cfg,idleLoading,limitsLoading,idleError,limitsError,loadIdle,loadLimits]);
 async function changeIdle(enabled:boolean){if(idleBusy||idleLoading||idle===null)return;setIdleBusy(true);setIdleError("");setIdleNotice("");try{const x=await settingsApi<{enabled:boolean}>("idle-page","PUT",{enabled});if(mounted.current){setIdle(x.enabled);setIdleNotice(tr("Server setting saved.","تنظیم سرور ذخیره شد."))}}catch(e){if(mounted.current)setIdleError(String(e))}finally{if(mounted.current)setIdleBusy(false)}}
 function update(patch:Partial<Limits>){setLimitsNotice("");setCfg(c=>c?{...c,...patch}:c)}
 async function saveLimits(){if(!cfg||!dirty||invalid||limitsBusy||limitsLoading)return;setLimitsBusy(true);setLimitsError("");setLimitsNotice("");try{const x=await settingsApi<Limits>("request-limits","PUT",cfg);if(mounted.current){setCfg(x);setSaved(x);setLimitsNotice(tr("Request limits saved.","محدودیت‌های درخواست ذخیره شدند."))}}catch(e){if(mounted.current)setLimitsError(String(e))}finally{if(mounted.current)setLimitsBusy(false)}}
 const localChange=(id:keyof Preferences,v:boolean)=>{onChange({...prefs,[id]:v});setLocalNotice(tr("Saved on this browser.","در همین مرورگر ذخیره شد."))};
 const isLocal=section==="appearance"||section==="behavior";
 const visibleOptions=(id:Section)=>options.filter(o=>o.section===id&&matches(q,o.en,o.fa,o.desc,o.descFa,...sections.filter(s=>s.id===id).flatMap(s=>[s.en,s.fa])));
 const showTheme=matches(q,"theme dark light appearance", "پوسته تاریک روشن ظاهر");
 const showIdle=matches(q,"idle page browser execution warm tab", "تب آماده اجرای مرورگر");
 const showApi=matches(q,"api context request limits compaction messages history", "درخواست کانتکست محدودیت پیام فشرده سازی تاریخچه",...limitFields.flatMap(f=>[f.en,f.fa,f.desc,f.descFa]));
 const show=(id:Section)=>!q?section===id:id==="appearance"?showTheme||visibleOptions(id).length>0:id==="behavior"?visibleOptions(id).length>0:id==="browser"?showIdle:showApi;
 const scope=(server=false)=><span className="settings-scope">{server?tr("Server-wide","سراسری سرور"):tr("This browser","این مرورگر")}</span>;
 const title=(id:Section,description:string,server=false)=>{const s=sections.find(x=>x.id===id)!;return <div className="sectionhead settings-head"><div className="settings-heading"><span className="settings-icon"><SettingIcon id={id}/></span><div><h2>{tr(s.en,s.fa)}</h2><p>{description}</p></div></div>{scope(server)}</div>};
 const renderOptions=(id:Section)=>visibleOptions(id).map(o=><SwitchRow key={o.id} label={tr(o.en,o.fa)} description={tr(o.desc,o.descFa)} checked={prefs[o.id]} onChange={v=>localChange(o.id,v)}/>);
 return <div className="settings-page settings-redesign">
 <div className="settings-top"><div><h2>{tr("Make WebBridge work your way","WebBridge را مطابق نیاز خود تنظیم کنید")}</h2><p>{tr("Personal preferences and shared server settings are kept separate.","تنظیمات شخصی و تنظیمات مشترک سرور از هم جدا هستند.")}</p></div><div className="settings-search"><SettingIcon id="search"/><input value={query} onChange={e=>setQuery(e.target.value)} aria-label={tr("Search settings","جستجوی تنظیمات")} placeholder={tr("Search settings…","جستجوی تنظیمات…")}/>{query&&<button type="button" className="ghost small" aria-label={tr("Clear search","پاک کردن جستجو")} onClick={()=>setQuery("")}>×</button>}</div></div>
 <div className="settings-layout">
 <nav className="settings-nav" aria-label={tr("Settings categories","دسته‌بندی تنظیمات")}>{sections.map(s=><button type="button" key={s.id} className={!q&&section===s.id?"active":""} aria-current={!q&&section===s.id?"page":undefined} onClick={()=>{setSection(s.id);setQuery("")}}><SettingIcon id={s.id}/><span><b>{tr(s.en,s.fa)}</b><small>{tr(s.desc,s.descFa)}</small></span>{s.id==="api"&&dirty&&<i className="settings-dirty-dot" title={tr("Unsaved changes","تغییرات ذخیره‌نشده")}/>}</button>)}</nav>
 <div className="settings-content">
 {q&&<p className="settings-search-caption" role="status">{tr("Search results","نتایج جستجو")}</p>}
 {show("appearance")&&<section className="card">{title("appearance",tr("Choose a comfortable look for your workspace.","ظاهر مناسب فضای کاری خود را انتخاب کنید."))}
 {showTheme&&<div className="settings-theme"><div><b>{tr("Color theme","پوسته رنگی")}</b><small>{tr("Choose light or dark mode.","حالت روشن یا تاریک را انتخاب کنید.")}</small></div><div className="settings-theme-options">{([false,true] as const).map(v=><button key={String(v)} type="button" className={"settings-theme-option "+(dark===v?"selected":"")} aria-pressed={dark===v} onClick={()=>{setDark(v);setLocalNotice(tr("Saved on this browser.","در همین مرورگر ذخیره شد."))}}><span className={"theme-mini "+(v?"theme-dark":"theme-light")}><i/><span><i/><i/></span></span><span>{v?tr("Dark","تاریک"):tr("Light","روشن")}</span>{dark===v&&<span className="theme-check" aria-hidden>✓</span>}</button>)}</div></div>}
 {renderOptions("appearance")}</section>}
 {show("behavior")&&<section className="card">{title("behavior",tr("Control how the dashboard updates and displays information.","نحوه به‌روزرسانی و نمایش اطلاعات داشبورد را تنظیم کنید."))}{renderOptions("behavior")}</section>}
 {(show("appearance")||show("behavior"))&&<section className="card settings-local-footer"><div><b>{tr("Personal preferences","تنظیمات شخصی")}</b><p>{localNotice||tr("Changes apply immediately and are saved in this browser.","تغییرات بلافاصله اعمال و در همین مرورگر ذخیره می‌شوند.")}</p></div><button className="ghost" onClick={async()=>{if(await askConfirm(tr("Reset appearance and dashboard preferences to defaults? Server settings will not change.","تنظیمات ظاهر و رفتار داشبورد بازنشانی شوند؟ تنظیمات سرور تغییر نمی‌کنند."))){onChange({...defaults});setDark(true);setLocalNotice(tr("Personal preferences reset.","تنظیمات شخصی بازنشانی شدند."))}}}>{tr("Reset preferences","بازنشانی تنظیمات شخصی")}</button></section>}
 {show("browser")&&<section className="card">{title("browser",tr("Control shared browser execution settings.","تنظیمات مشترک اجرای مرورگر را مدیریت کنید."),true)}
 <SwitchRow label="Idle Page" description={tr("Keep an eligible empty page ready so new normal conversations can start faster.","یک صفحه خالی سازگار آماده نگه می‌دارد تا گفتگوهای عادی جدید سریع‌تر شروع شوند.")} checked={idle===true} disabled={idle===null||idleBusy||idleLoading} status={idleLoading?tr("Loading…","بارگیری…"):idleBusy?tr("Saving…","ذخیره…"):idle===null?tr("Unknown","نامشخص"):undefined} onChange={v=>void changeIdle(v)}/>
 <div className="settings-detail"><b>{tr("What changes?","چه چیزی تغییر می‌کند؟")}</b><p>{tr("Uses extra managed browser tabs. Private chats stay separate. Eligibility, capacity and replenishment depend on the browser and Smart Engine policies.","از تب‌های مدیریت‌شده اضافی استفاده می‌کند. گفتگوهای خصوصی جدا می‌مانند. شرایط استفاده، ظرفیت و جایگزینی به مرورگر و سیاست‌های Smart Engine بستگی دارد.")}</p></div>
 {idleError&&<div className="settings-feedback error" role="alert"><span>{idleError}</span><button className="ghost small" disabled={idleBusy||idleLoading} onClick={()=>void loadIdle()}>{tr("Retry","تلاش مجدد")}</button></div>}
 {idleNotice&&<p className="settings-feedback settings-success" role="status">{idleNotice}</p>}
 <div className="settings-link-row"><span>{tr("For adaptive tab capacity and other execution controls:","برای ظرفیت تطبیقی تب و سایر کنترل‌های اجرا:")}</span><button className="ghost small" onClick={()=>onNavigate("smartwebbridge")}>Smart WebBridge ↗</button></div></section>}
 {show("api")&&<section className="card">{title("api",tr("Protect the server from oversized requests and manage long conversations.","از سرور در برابر درخواست‌های بسیار بزرگ محافظت کنید و گفتگوهای طولانی را مدیریت کنید."),true)}
 {limitsLoading&&!cfg&&<div className="wb-skeleton" role="status" aria-label={tr("Loading settings","بارگیری تنظیمات")}><div/><div/><div/></div>}
 {cfg&&<form onSubmit={e=>{e.preventDefault();void saveLimits()}}><fieldset disabled={limitsBusy||limitsLoading} className="settings-fieldset">
 <div className="settings-subheading"><h3>{tr("Request limits","محدودیت درخواست‌ها")}</h3><p>{tr("Requests above these hard limits are rejected before execution.","درخواست‌های بالاتر از این سقف‌ها پیش از اجرا رد می‌شوند.")}</p></div>
 <div className="settings-number-grid">{limitFields.slice(0,2).map(f=><label key={f.id}><b>{tr(f.en,f.fa)}</b><small>{tr(f.desc,f.descFa)}</small><div className="settings-number"><input type="number" step={1} required min={f.min} max={f.max} value={Number.isNaN(cfg[f.id])?"":cfg[f.id]} onChange={e=>update({[f.id]:e.target.valueAsNumber})}/><span>{tr(f.unit,f.unitFa)}</span></div><small dir="ltr">{format(f.min)} – {format(f.max)}</small></label>)}</div>
 <div className="settings-subheading settings-context-title"><h3>{tr("Conversation history","تاریخچه گفتگو")}</h3><p>{tr("Per-model context budgets take precedence.","بودجه اختصاصی مدل اولویت دارد.")}</p></div>
 <SwitchRow label={tr("Automatic context compaction","فشرده‌سازی خودکار کانتکست")} description={tr("When history grows too large, preserve the current task and tool-call batches while explicitly omitting older context if necessary.","وقتی تاریخچه بیش از حد بزرگ شود، کار فعلی و مجموعه فراخوانی ابزار حفظ می‌شود و در صورت نیاز بخش قدیمی با برچسب حذف می‌شود.")} checked={cfg.auto_compact} disabled={limitsBusy||limitsLoading} onChange={v=>update({auto_compact:v})}/>
 <div className={"settings-number-grid "+(!cfg.auto_compact?"settings-number-muted":"")}>{limitFields.slice(2).map(f=><label key={f.id}><b>{tr(f.en,f.fa)}</b><small>{cfg.auto_compact?tr(f.desc,f.descFa):tr("Stored for when automatic compaction is enabled.","برای زمان فعال بودن فشرده‌سازی خودکار ذخیره می‌شود.")}</small><div className="settings-number"><input type="number" required step={1} min={f.min} max={f.max} value={Number.isNaN(cfg[f.id])?"":cfg[f.id]} onChange={e=>update({[f.id]:e.target.valueAsNumber})}/><span>{tr(f.unit,f.unitFa)}</span></div><small dir="ltr">{format(f.min)} – {format(f.max)}</small></label>)}</div>
 <details className="settings-explanation"><summary>{tr("How context limits work","محدودیت کانتکست چگونه عمل می‌کند؟")}</summary><p>{tr("Automatic compaction does not override incoming request limits. In append-only history, automatic overflow compaction is disabled unless a per-model context budget applies. Older context may be omitted; review your model configuration when continuity matters.","فشرده‌سازی خودکار سقف ورودی را تغییر نمی‌دهد. در حالت append، فشرده‌سازی خودکار سرریز غیرفعال است مگر بودجه اختصاصی مدل اعمال شود. ممکن است تاریخچه قدیمی حذف شود؛ برای حفظ پیوستگی، تنظیمات مدل را بررسی کنید.")}</p></details>
 </fieldset><div className="settings-savebar"><div><strong>{dirty?tr("Unsaved changes","تغییرات ذخیره‌نشده"):tr("All changes saved","همه تغییرات ذخیره شده‌اند")}</strong><small>{invalid?tr("Enter values within the allowed ranges.","مقادیر را در محدوده مجاز وارد کنید."):tr("Applies to new API requests after saving.","پس از ذخیره برای درخواست‌های جدید API اعمال می‌شود.")}</small></div><div className="settings-save-actions"><button type="button" className="ghost" disabled={limitsBusy||limitsLoading} onClick={()=>{setCfg({...recommended});setLimitsNotice(tr("Recommended values loaded. Save to apply.","مقادیر پیشنهادی بارگیری شدند؛ برای اعمال ذخیره کنید."))}}>{tr("Recommended values","مقادیر پیشنهادی")}</button><button type="button" className="ghost" disabled={!dirty||limitsBusy||limitsLoading} onClick={()=>{setCfg(saved);setLimitsNotice("");setLimitsError("")}}>{tr("Discard","لغو تغییرات")}</button><button className="primary" disabled={!dirty||invalid||limitsBusy||limitsLoading}>{limitsBusy?tr("Saving…","در حال ذخیره…"):tr("Save changes","ذخیره تغییرات")}</button></div></div></form>}
 {limitsError&&<div className="settings-feedback error" role="alert"><span>{limitsError}</span><button className="ghost small" disabled={limitsBusy||limitsLoading} onClick={async()=>{if(!dirty||await askConfirm(tr("Reload server settings and discard unsaved changes?","تنظیمات سرور بارگیری و تغییرات ذخیره‌نشده حذف شوند؟")))void loadLimits()}}>{tr("Reload","بارگیری مجدد")}</button></div>}
 {limitsNotice&&<p className="settings-feedback settings-success" role="status">{limitsNotice}</p>}</section>}
 {q&&!sections.some(s=>show(s.id))&&<section className="card settings-empty"><SettingIcon id="search"/><h3>{tr("No matching settings","تنظیمات مطابق جستجو یافت نشد")}</h3><p>{tr("Try another keyword or browse a category.","کلیدواژه دیگری امتحان کنید یا یک دسته را باز کنید.")}</p><button className="ghost" onClick={()=>setQuery("")}>{tr("Clear search","پاک کردن جستجو")}</button></section>}
 {!q&&<div className="settings-footnote">{isLocal?tr("These preferences affect only this browser.","این ترجیحات فقط همین مرورگر را تحت تأثیر قرار می‌دهند."):tr("Server-wide changes affect connected clients or API requests.","تغییرات سراسری بر مرورگرهای متصل یا درخواست‌های API اثر می‌گذارند.")}</div>}
 </div></div></div>
}
