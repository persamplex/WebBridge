(async () => {
 const {t,error,init,toggle,staticMarkup}=WB_I18N;await init();
 if(globalThis.__wbStudio){globalThis.__wbStudio.show();return}
 const params=new URLSearchParams(location.search);
 const pageURL=new URL(params.get("site")||"https://invalid.example");
 const root=document.body;
 const frameSend=async(operation,data={})=>{
   const r=await chrome.runtime.sendMessage({type:"studio_frame",operation,data});
   if(!r||r.error)throw Error(r?.error||"Studio unavailable");
   return r.result;
 };
 const tools={
   busy:()=>false,
   capture:role=>frameSend("local_capture",{role,captureScope:capturePhase,session:config(),elements:model?.elements||{}}),
   testLocator:(loc,index=null,highlight=true)=>frameSend("local_test",{locator:loc,index,highlight,phase:currentPhase(),session:config(),elements:model?.elements||{}}),
   record:(preset=false)=>frameSend("local_record",{preset,captureScope:capturePhase,session:config(),elements:model?.elements||{}}),
   workflow:args=>frameSend("local_workflow",{...args,session:config(),elements:model?.elements||{}})
 };
 const host={style:{set display(value){}}};
 const style=document.createElement("style");style.textContent=`
 html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;color-scheme:dark;font:13px/1.45 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#eaf1fa;letter-spacing:normal;text-align:left}*{box-sizing:border-box}button,input,select{font:inherit}button{cursor:pointer}button:disabled{opacity:.42;cursor:not-allowed}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #65e4c6;outline-offset:2px}
 .panel{color:#eaf1fa;background:#101b2c;border:1px solid #344d60;box-shadow:0 12px 48px #0007;border-radius:16px;overflow:hidden;animation:appear .24s cubic-bezier(.2,.8,.2,1);max-height:100vh;display:flex;flex-direction:column}
 header{display:flex;align-items:center;justify-content:space-between;padding:12px 13px;border-bottom:1px solid #26384b;background:linear-gradient(125deg,#18333c,#142134);gap:8px;cursor:grab;user-select:none}header strong{display:block;font-size:14px;letter-spacing:-.3px}header small{color:#9db1c4;font-size:10px;display:block;margin-top:3px}.brand{display:flex;gap:8px;align-items:center;min-width:0}.logo{width:32px;height:32px;background:#1a3e3d;border:1px solid #457b73;border-radius:9px;display:grid;place-items:center;color:#65e4c6;font-weight:800;font-size:16px}.head-actions{display:flex;gap:5px}.icon{background:#152638;border:1px solid #34495c;color:#b9cadb;border-radius:7px;min-width:26px;height:27px}.icon:hover{border-color:#65e4c6;color:#65e4c6}
 .body{padding:14px;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#385263 transparent}.eyebrow{font-size:10px;color:#7acdbb;letter-spacing:1.4px;font-weight:700}h2,h3,p{margin:0}h2{font-size:21px;line-height:1.2;font-weight:720;letter-spacing:-.6px;margin:5px 0 6px}p{color:#9bafc3;line-height:1.45;font-size:12px}label{display:block;font-size:11px;color:#aabed2;margin:9px 0 5px;font-weight:600}input,select{width:100%;height:34px;background:#0b1524;color:#e8f1fa;border:1px solid #33475d;border-radius:7px;padding:6px 9px;outline:none;min-width:0}input:focus,select:focus{border-color:#65e4c6}
 .btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid #344a61;border-radius:7px;background:#18283b;color:#d4e4f1;padding:6px 9px;min-height:29px;font-size:11px;font-weight:650;transition:background .16s,transform .16s,border .16s;white-space:nowrap}.btn:not(:disabled):hover{transform:translateY(-1px);border-color:#65e4c6;color:#65e4c6}.primary{background:#65e4c6;border-color:#65e4c6;color:#102e28}.primary:not(:disabled):hover{background:#91f5dd;color:#102e28}.wide{width:100%;margin-top:9px}.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.row input,.row select{flex:1;min-width:80px}.notice{font-size:11px;line-height:1.4;border-radius:8px;padding:9px;margin:9px 0;background:#153b35;border:1px solid #387a6d;color:#b6f2e3;overflow-wrap:anywhere;animation:appear .2s}.notice.bad{background:#492a36;border-color:#8e4d59;color:#ffd2d4}.notice:empty{display:none}.progress{height:4px;background:#283a4e;border-radius:6px;overflow:hidden;margin:10px 0}.progress span{height:100%;display:block;background:linear-gradient(90deg,#35ad99,#79f5d6);border-radius:6px;transition:width .35s}.modelhead{display:flex;justify-content:space-between;align-items:center;gap:7px;margin-bottom:8px}.pill{padding:4px 8px;border-radius:15px;font-size:10px;font-weight:650;color:#a7bacd;background:#233449;white-space:nowrap}.pill.ready{color:#75ecd1;background:#19453e}.pill.error{color:#ffb1b2;background:#482d3b}.pill.draft{color:#f2d293;background:#433c32}.site{overflow-wrap:anywhere;font-size:11px;color:#9bafc3}.element{border:1px solid #2b3d51;border-radius:10px;padding:9px;margin:7px 0;background:#142236;transition:border .2s,background .2s;animation:appear .2s}.element:hover{border-color:#4b6d79}.element.mapped{border-left:3px solid #659db2}.element.good{border-left:3px solid #65e4c6}.element.fail{border-left:3px solid #f98e9a}.element-head{display:flex;gap:8px;align-items:center;justify-content:space-between;margin-bottom:7px}.element-title{font-size:12px;font-weight:650}.sub{color:#91a7bd;font-size:10px;margin-top:3px;overflow-wrap:anywhere}.dot{display:inline-block;width:7px;height:7px;background:#65798f;border-radius:50%;margin-right:5px}.good .dot{background:#65e4c6;box-shadow:0 0 9px #65e4c66b;animation:pulse 2s infinite}.fail .dot{background:#ff9da7}.group{border-top:1px solid #2a3c50;padding:7px 0;margin-top:5px}.group code{display:block;font:10px ui-monospace,monospace;color:#9fc6d4;overflow-wrap:anywhere;max-height:32px;overflow:auto;margin:3px 0 5px}.group-top{display:flex;align-items:center;justify-content:space-between;gap:4px;color:#a8bed0;font-size:10px}.result{font-size:10px;color:#73e8ce;overflow-wrap:anywhere;line-height:1.4;margin-top:5px}.result.bad{color:#ffb1b4}.section{border-top:1px solid #2b3d51;padding-top:10px;margin-top:12px}.section h3{font-size:12px;margin-bottom:4px}.link{color:#8edfcf;background:transparent;border:0;padding:4px;font-size:11px}.muted{color:#95a9c1}.busy{display:flex;align-items:center;gap:8px;font-size:11px;color:#9af0dc;margin:8px 0}.spinner{width:13px;height:13px;border-radius:50%;border:2px solid #65e4c644;border-top-color:#65e4c6;animation:spin .7s linear infinite}.busy[hidden]{display:none}.footer{padding:9px 12px;border-top:1px solid #293d50;background:#101b2b;display:flex;justify-content:space-between;font-size:10px;color:#8ca5ba}.hidden{display:none!important}.valid{margin-top:6px;border:1px solid #31495c;border-radius:7px;padding:7px;color:#b4cadb;font-size:11px;overflow-wrap:anywhere}.valid.ok{border-color:#3e8b77}.valid.fail{border-color:#8d4a57}.collapsed .body,.collapsed .footer,.collapsed .operation{display:none}.file{display:none}.import-tile{border:1px dashed #3c5269;border-radius:10px;padding:11px;margin-top:8px;display:flex;align-items:center;gap:8px;background:#0e1929}.import-tile .filename{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#aabed2;font-size:11px}.section h3{font-weight:650}.intro-card{padding:12px;border:1px solid #2e4657;border-radius:11px;background:linear-gradient(125deg,#18333c,#142337);margin-bottom:13px}.site-chip{display:inline-flex;align-items:center;gap:6px;color:#a2e3d5;background:#183c36;padding:5px 8px;border-radius:6px;margin-top:9px;font-size:11px;max-width:100%;overflow-wrap:anywhere}.logo img{width:32px;height:32px;display:block}.logo{border:0;background:transparent}.section .wide{margin-top:7px}.btn:active{transform:scale(.97)}.operation{padding:0 12px;flex-shrink:0}.operation:has(.notice:empty):has(.busy[hidden]){display:none}.busy{flex-wrap:wrap}.busy #busyText{flex:1;min-width:100px}.phase-card{padding:10px;border:1px solid #2e4657;background:#132337;border-radius:10px;margin:10px 0}.phase-card h3{font-size:12px;margin-bottom:5px}.phase-row{display:flex;align-items:center;gap:7px;justify-content:space-between}.phase-row select{width:auto;flex:1}.preview{padding:8px;background:#0e1929;border-radius:7px;border:1px solid #30445a;margin-top:6px;max-height:86px;overflow:auto;color:#c5dbe8;font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere}.session-check{display:flex;gap:7px;align-items:center;margin:10px 0}.session-check input{width:15px;height:15px;flex-shrink:0}.session-check label{margin:0}.pill.validating{background:#433c32;color:#f2d293}.actionrow{display:flex;gap:5px;align-items:center;justify-content:space-between;margin:6px 0;color:#c2d5e5}
 html[dir=rtl],html[dir=rtl] body{font-family:Tahoma,"Segoe UI",Arial,sans-serif;text-align:right;line-height:1.65}html[dir=rtl] h2,html[dir=rtl] .eyebrow,html[dir=rtl] header strong{letter-spacing:normal}html[dir=rtl] .dot{margin-right:0;margin-left:5px}html[dir=rtl] .element{border-left:1px solid #2b3d51}html[dir=rtl] .element.mapped{border-right:3px solid #659db2}html[dir=rtl] .element.good{border-right:3px solid #65e4c6}html[dir=rtl] .element.fail{border-right:3px solid #f98e9a}html[dir=rtl] input:not([type=checkbox]),html[dir=rtl] .group code,html[dir=rtl] .site{direction:ltr;unicode-bidi:isolate;text-align:left}html[dir=rtl] .btn{line-height:1.55;white-space:normal}html[dir=rtl] .footer{font-size:10px;gap:6px}.lang-toggle{font-size:10px;font-weight:700}
 @font-face{font-family:Vazirmatn;src:url("fonts/Vazirmatn.woff2") format("woff2");font-weight:100 900;font-display:swap}
 html[dir=rtl],html[dir=rtl] body{font-family:Vazirmatn,Tahoma,sans-serif;font-size:13px;line-height:1.75}html[dir=rtl] button,html[dir=rtl] select{font-family:inherit;font-weight:550}html[dir=rtl] .element-title{font-size:13px;font-weight:650}html[dir=rtl] .sub,html[dir=rtl] .group-top{font-size:11px;line-height:1.7}html[dir=rtl] .notice{font-size:12px;line-height:1.8}html[dir=rtl] h2{font-size:18px;font-weight:650}html[dir=rtl] .btn{font-size:11px;padding:6px 9px}html[dir=rtl] .footer{font-size:10px;font-weight:400}.scope-warning{border-inline-start:3px solid #e6bd77!important}.test-result{padding:9px 10px;margin-top:8px;border:1px solid #345266;border-radius:8px;background:#0d1928;font-size:11px;line-height:1.65}.test-result strong{font-weight:650;display:block}.test-result p{font-size:11px;margin:4px 0}.ok-result strong{color:#74dfc4}.scope-result{border-color:#9c7948}.scope-result strong{color:#f2d293}.fail-result{border-color:#975763}.fail-result strong{color:#ffb5bd}.scope-button{margin-top:5px;width:100%;border-color:#9c7948}.group-scope{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0;font-size:11px;color:#a8bed0}.group-scope select{width:125px;height:29px;font-size:11px}.selector-details{font-size:11px;color:#9eb6c8;margin:7px 0}.selector-details summary{cursor:pointer}.selector-details code{white-space:pre-wrap;max-height:100px!important;direction:ltr;text-align:left}.phase-summary{margin:5px 0;color:#9cd8cd}.footer-local:before{content:"● ";color:#75d8c0}
 .preset-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:9px 0}.preset-card{padding:9px;border:1px solid #344d60;background:#142337;border-radius:9px;display:flex;flex-direction:column;gap:5px}.preset-card strong{font-size:12px}.preset-card .btn{width:100%}.preset-code{display:block;direction:ltr;text-align:left;background:#0d1928;border:1px solid #344d60;border-radius:7px;padding:8px;margin:5px 0 15px;font-size:11px;overflow-wrap:anywhere}
 @keyframes appear{from{opacity:0;transform:translateY(7px) scale(.99)}to{opacity:1;transform:translateY(0) scale(1)}}@keyframes pulse{50%{opacity:.5}}@keyframes spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
 `;
 root.append(style);
 const panel=document.createElement("section");panel.className="panel";
 panel.innerHTML='<header><div class="brand"><div class="logo"><img src="icons/icon48.png" alt=""></div><div><strong>WebBridge Studio</strong><small>On-page model builder</small></div></div><div class="head-actions"><button class="icon lang-toggle" id="language" title="Language">فا</button><button class="icon" id="min" title="Minimize">−</button><button class="icon" id="close" title="Close">×</button></div></header><div id="operation" class="operation"><div id="busy" class="busy" hidden><span class="spinner"></span><span id="busyText"></span><button id="cancelValidation" class="btn" hidden>Cancel</button></div><div id="notice" class="notice" role="status"></div></div><div class="body"><div id="view"></div></div><div class="footer"><span><span class="footer-local">Browser-local studio</span></span><span>Changes sync to server</span></div>';
 root.append(panel);staticMarkup(panel);
 const $=id=>document.getElementById(id);
 $("language").textContent=WB_I18N.lang==="fa"?"EN":"فا";$("language").onclick=async()=>{if(busy)return;await toggle();location.reload()};
 const roles=[["input",t("Message input"),true],["send",t("Send button"),true],["response",t("Assistant response"),true],["reasoning",t("Visible reasoning"),false],["stop",t("Stop generation"),false],["completion",t("Completion indicator"),false],["new_chat",t("New chat"),false],["private_chat",t("Private chat"),false],["private_indicator",t("Private mode indicator"),false]];
 let model=null,models=[],busy=false,results={},openGroups=new Set(),draftName="",actionName="",actionValue="",importFile=null;
 let lastPhasePoll=0,lastModelPoll=0,currentURL=pageURL.href,capturePhase="auto",polling=false,sessionDraft=null,validationRequest=false,livePhase=null;
 function phaseText(phase){return t(phase==="home"?"Home":phase==="chat"?"In chat":"Any page")}
 function currentPhase(){
   if(livePhase)return livePhase;
   const home=model?.session?.home_url||pageURL.origin;
   try{return new URL(currentURL).pathname.replace(/\/$/,"")===new URL(home).pathname.replace(/\/$/,"")?"home":"chat"}catch{return "any"}
 }
 function config(){return model?.session||{home_url:pageURL.origin+"/",strategy:"current",fresh_each_request:false,quiet_seconds:6,strict_completion:false}}

 const send=frameSend;
 function stageText(label){if(label.startsWith("Waiting for "))return t("Waiting for ")+label.slice(12);if(label.startsWith("Capture "))return t("Capture ")+t(label.slice(8));return t(label)}

 function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
 function btn(text,fn,cls="btn"){const e=el("button",cls,text);e.type="button";e.disabled=busy;e.addEventListener("click",fn);return e}
 function note(text="",bad=false){$("notice").textContent=error(text);$("notice").className="notice"+(bad?" bad":"")}
 function progress(label){busy=!!label;$("language").disabled=busy;$("busy").hidden=!busy;$("busyText").textContent=stageText(label||"");$("cancelValidation").hidden=!(model?.status==="validating"||label?.includes("Validating"));render()}
 $("cancelValidation").onclick=async()=>{try{await send("cancel_validation",{name:model.name});note(t("Cancellation requested. The website may still be generating."))}catch(e){note(e.message,true)}};
 async function poll(){
   if(polling)return;polling=true;
   try{
     const page=await send("current_page");if(page.url!==currentURL){currentURL=page.url;livePhase=null;results={};if(!busy){note(t("Page changed. Check the mapping for this view."));try{livePhase=await send("local_phase",{session:config(),elements:model?.elements||{}})}catch{}render()}}
     if(model&&!busy&&!page.busy&&Date.now()-lastPhasePoll>2500){
       lastPhasePoll=Date.now();
       try{const phase=await send("local_phase",{session:config(),elements:model.elements});if(phase!==livePhase){livePhase=phase;const label=panel.querySelector(".phase-summary");if(label)label.textContent=t("Current page")+": "+phaseText(phase)}}catch{}
     }
     if(model&&!busy&&Date.now()-lastModelPoll>5000){
       lastModelPoll=Date.now();const list=await send("list"),fresh=list.find(x=>x.name===model.name);
       if(!fresh){model=null;models=list;results={};sessionDraft=null;note(t("Model not found"));render()}
       else if(fresh.version!==model.version){model=fresh;results={};sessionDraft=null;note(t("Model changed. Reload the studio."));render()}
     }
     if(model&&(model.status==="validating"||(!$("cancelValidation").hidden))){
       const fresh=(await send("list")).find(x=>x.name===model.name);
       if(fresh){model=fresh;if(fresh.status==="validating"){$("busy").hidden=false;$("busyText").textContent=stageText(fresh.validation_stage||"Validating…");$("cancelValidation").hidden=false}
         else if(!validationRequest){progress("");note(fresh.status==="ready"?t("Model ready for API calls"):t("Validation stopped. Review the results."),fresh.status!=="ready")}}
     }
   }catch(e){if(model?.status==="validating")note(t("Connection interrupted: ")+e.message,true)}finally{polling=false}
 }
 setInterval(poll,1500);
 chrome.storage.onChanged.addListener((changes,area)=>{if(area==="local"&&changes.wb_language&&!busy&&changes.wb_language.newValue!==WB_I18N.lang)location.reload()});
 async function run(label,fn){if(busy)return;note();progress(label);try{await fn()}catch(e){note(error(e.message||String(e)),true)}finally{if(model?.status==="validating")progress(model.validation_stage||"Validating…");else progress("")}}
 function heading(title,desc){const d=el("div");d.append(el("h2","",title),el("p","",desc));return d}
 async function refresh(){models=await send("list");if(model){model=models.find(x=>x.name===model.name)||null}else{model=models.find(x=>x.attached)||null}if(model){try{livePhase=await send("local_phase",{session:config(),elements:model.elements})}catch{}}if(model?.status==="validating"){busy=true;$("busy").hidden=false;$("busyText").textContent=stageText(model.validation_stage||"Validating…");$("cancelValidation").hidden=false}render()}
 async function setModel(m){model=m;results={};sessionDraft=null;openGroups.clear();await refresh()}
 async function saveElement(role,loc){model=await send("element",{name:model.name,version:model.version,role,locator:loc});results={...results,[role]:null};note(t("Saved to server"))}
 async function pick(role,hint=false){
   await run(hint?"Capture alternative element…":"Capture "+role+"…",async()=>{
    if(tools.busy())throw Error(t("Browser operation in progress"));
    host.style.display="none";let selected;
    try{selected=await tools.capture(role)}finally{host.style.display="block"}
    const loc=hint?structuredClone(model.elements[role]):{...selected,hints:[]};
    if(hint){loc.hints=loc.hints||[];if(loc.hints.length>=8)throw Error(t("Maximum eight hints per element"));if(loc.hints.some(h=>JSON.stringify(h.selectors)===JSON.stringify(selected.selectors)&&((h.phase||"any")===selected.phase))||(JSON.stringify(loc.selectors)===JSON.stringify(selected.selectors)&&(loc.phase||"any")===selected.phase))throw Error(t("This element is already captured"));loc.hints.push({selectors:selected.selectors,tag:selected.tag,phase:selected.phase,expected_text:selected.expected_text||null})}
    else if(model.elements[role]?.hints)loc.hints=model.elements[role].hints;
    await saveElement(role,loc);openGroups.add(role);
    try{results[role]={...await tools.testLocator(loc,hint?loc.hints.length:null),ok:true}}catch(e){results[role]={ok:false,error:e.message}}
   })
 }
 async function test(role,index=null){if(busy)return;try{const r=await tools.testLocator(model.elements[role],index);results[role]={...r,ok:true};note(statusText({...r,ok:true}),false)}catch(e){results[role]={ok:false,error:e.message};note(e.message,true)}render()}
 async function changeHint(role,index,operation){await run(t("Saving hints…"),async()=>{const loc=structuredClone(model.elements[role]);if(operation==="remove")loc.hints.splice(index-1,1);else if(operation==="up"&&index>1)[loc.hints[index-2],loc.hints[index-1]]=[loc.hints[index-1],loc.hints[index-2]];else if(operation==="primary"){const h=loc.hints[index-1];loc.hints[index-1]={selectors:loc.selectors,tag:loc.tag,phase:loc.phase||"any",expected_text:loc.expected_text||null};loc.selectors=h.selectors;loc.tag=h.tag;loc.phase=h.phase||"any";loc.expected_text=h.expected_text||null}await saveElement(role,loc)})}
 async function setScope(role,index,phase){
   await run(t("Saving settings…"),async()=>{
     const loc=structuredClone(model.elements[role]),group=index?loc.hints[index-1]:loc;
     group.phase=phase;await saveElement(role,loc);
     try{results[role]={...await tools.testLocator(loc,index),ok:true}}catch(e){results[role]={ok:false,error:e.message}}
     note(t("Scope updated"));
   })
 }
 function statusText(r){
   if(!r.ok)return error(r.error);
   if(r.scopeMismatch)return t("Found outside saved scope");
   return t("Element found")+(r.disabled?" · "+t("Control disabled"):"");
 }
 function showResult(role,res,card){
   const box=el("div","test-result"+(!res.ok?" fail-result":res.scopeMismatch?" scope-result":" ok-result"));
   box.append(el("strong","",statusText(res)));
   if(res.ok){
     box.append(el("p","",t("Current page")+": "+phaseText(res.currentPhase||"any")+" · "+t("Saved scope")+": "+phaseText(res.phase||"any")));
     if(res.scopeMismatch){box.append(el("p","",t("This element exists here, but the saved scope excludes this page. Enable it on both pages if it is the same control.")),btn(t("Use on all pages"),()=>setScope(role,res.index,"any"),"btn scope-button"))}
     if(res.relaxed)box.append(el("p","",t("Matched stable attribute after editor type changed")));
     if(res.preview)box.append(el("div","preview",res.preview));
   }
   card.append(box);
 }
 function formatNum(n){return WB_I18N.lang==="fa"?Number(n).toLocaleString("fa-IR"):String(n)}
 function render(){
  const view=$("view");const body=panel.querySelector(".body"),scroll=body.scrollTop;view.replaceChildren();requestAnimationFrame(()=>{body.scrollTop=scroll});
  if(!model){
    const intro=el("div","intro-card");intro.append(el("span","eyebrow",t("CURRENT WEBSITE")),heading(t("Create or edit a model"),t("Capture and validate without leaving this page.")),el("div","site-chip","● "+pageURL.hostname));view.append(intro);
    if(models.length){const label=el("label","",t("Existing models"));const select=el("select");select.append(new Option(t("Select model"),""));models.forEach(m=>select.append(new Option(m.name+" · "+t(m.status),m.name)));view.append(label,select,btn(t("Attach selected model to this tab"),()=>run(t("Attaching model…"),async()=>{if(!select.value)throw Error(t("Choose a model"));await setModel(await send("bind",{name:select.value}));note(t("Model attached to this tab"))}),"btn wide"))}
    const label=el("label","",t("New model ID")),input=el("input");input.placeholder="my-web-model";input.value=draftName;input.maxLength=80;input.setAttribute("aria-label",t("New model ID"));input.autocomplete="off";input.spellcheck=false;input.addEventListener("input",()=>draftName=input.value);input.disabled=busy;view.append(label,input,btn(t("Create model from this website"),()=>run(t("Creating model…"),async()=>{if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(draftName.trim()))throw Error(t("Enter a valid model ID (letters, numbers, . _ -)"));await setModel(await send("create",{name:draftName.trim()}));draftName="";note(t("Model created. Capture the three required elements."))}),"btn primary wide"));input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!busy){e.preventDefault();view.querySelector(".primary")?.click()}});
    const imp=el("div","section");imp.append(el("h3","",t("Import saved model")));const file=el("input","file");file.type="file";file.id="model-file";file.accept=".webmodel,.json";file.addEventListener("change",async()=>{try{if(!file.files[0])return;importFile=JSON.parse(await file.files[0].text());draftName=importFile.name||"";note(t("Import loaded. Confirm the model ID."));render()}catch{note(t("Invalid file"),true)}});const tile=el("div","import-tile");const filename=el("span","filename",importFile?t("Model file loaded"):t("No file selected"));tile.append(btn(t("Choose file"),()=>file.click()),filename);imp.append(file,tile,btn(importFile?t("Import ")+(draftName||"model"):t("Import into current website"),()=>run(t("Importing model…"),async()=>{if(!importFile)throw Error(t("Choose a .webmodel file"));if(new URL(importFile.url).origin!==pageURL.origin)throw Error(t("Open the original model website before importing"));await setModel(await send("import",{...importFile,name:draftName||importFile.name}));importFile=null}),"btn wide"));view.append(imp);
    return;
  }
  const header=el("div","modelhead");const info=el("div");info.append(el("span","eyebrow",t("MODEL / ")+model.name),el("h2","",t("Element mapping")));header.append(info,el("span","pill "+model.status,WB_I18N.lang==="fa"?t(model.status):model.status.toUpperCase()));view.append(header,el("p","site",pageURL.hostname+" · v"+model.version));
  const settings=sessionDraft||config();
  const phase=el("div","phase-card");phase.append(el("h3","",t("Page & conversation setup")),el("p","",t("WebBridge detects the current page automatically. You can override the scope if needed.")));
  const phaseRow=el("div","phase-row"),phaseSelect=el("select");for(const [v,optionLabel] of [["auto",t("Automatic (recommended)")],["any",t("Any page")],["home",t("Home")],["chat",t("In chat")]])phaseSelect.append(new Option(optionLabel,v));phaseSelect.value=capturePhase;phaseSelect.disabled=busy;phaseSelect.onchange=()=>capturePhase=phaseSelect.value;phaseRow.append(el("span","sub",t("Capture scope")),phaseSelect);phase.append(phaseRow,el("p","phase-summary",t("Current page")+": "+phaseText(currentPhase())));
  const h=el("input");h.value=settings.home_url;h.placeholder="https://website.example/";h.disabled=busy;h.addEventListener("input",()=>{sessionDraft={...settings,home_url:h.value,strategy:strategy.value,fresh_each_request:fresh.checked,quiet_seconds:Number(quiet.value),strict_completion:strict.checked}});
  phase.append(el("label","",t("Home URL (new empty conversation)")),h);
  const strategy=el("select");for(const [v,optionLabel] of [["current",t("Keep current conversation")],["home",t("Open Home URL")],["button",t("Click New chat / recorded action")],["private",t("Private chat / recorded action")]])strategy.append(new Option(optionLabel,v));strategy.value=settings.strategy;strategy.disabled=busy;phase.append(el("label","",t("Fresh chat strategy")),strategy);
  const check=el("div","session-check"),fresh=el("input");fresh.type="checkbox";fresh.checked=settings.fresh_each_request;fresh.disabled=busy;check.append(fresh,el("label","",t("Start fresh for every API request")));phase.append(check);
  const quiet=el("input");quiet.type="number";quiet.min=3;quiet.max=20;quiet.value=String(settings.quiet_seconds);quiet.disabled=busy;phase.append(el("label","",t("Quiet time fallback (seconds)")),quiet);
  const strictRow=el("div","session-check"),strict=el("input");strict.type="checkbox";strict.checked=!!settings.strict_completion;strict.disabled=busy;strictRow.append(strict,el("label","",t("Require Stop / Completion signal")));phase.append(strictRow,el("p","sub",t("Enable for sites with long pauses, after mapping the generation controls.")));
  const change=()=>sessionDraft={home_url:h.value,strategy:strategy.value,fresh_each_request:fresh.checked,quiet_seconds:Number(quiet.value),strict_completion:strict.checked};strategy.onchange=change;fresh.onchange=change;quiet.oninput=change;strict.onchange=change;
  phase.append(btn(t("Save conversation settings"),()=>run(t("Saving settings…"),async()=>{change();model=await send("session",{name:model.name,version:model.version,session:sessionDraft});sessionDraft=null;livePhase=null;note(t("Conversation settings saved"))} ),"btn wide"));
  phase.append(el("p","",t("Private uses the site's own control. Capture a Private mode indicator to verify it. This does not change browser privacy settings.")));view.append(phase);
  const required=roles.filter(r=>r[2]&&model.elements[r[0]]).length;
  const pr=el("div","progress"),bar=el("span");bar.style.width=(required/3*100)+"%";pr.append(bar);view.append(pr,el("p","",formatNum(required)+t(" of 3 required elements captured · Select a row to inspect hints.")));
  const quick=el("div","row");quick.style.marginTop="8px";
  quick.append(btn(t("Test all"),async()=>{if(busy)return;let count=0;for(const [r] of roles){if(!model.elements[r])continue;try{const x=await tools.testLocator(model.elements[r],null,false);results[r]={ok:true,...x};if(!x.scopeMismatch)count++}catch(e){results[r]={ok:false,error:e.message}}}note(t("Matching elements in current scope")+": "+formatNum(count));render()}),btn(t("Reload"),()=>run(t("Refreshing model…"),refresh)),btn(t("Change model"),()=>{model=null;results={};render()}));view.append(quick);
  for(const [role,label,required] of roles){
    const loc=model.elements[role],res=results[role];const card=el("div","element"+(res?.ok===false?" fail":res?.scopeMismatch?" scope-warning":res?.ok?" good":loc?" mapped":""));
    const row=el("div","element-head"),title=el("div");const titleText=el("div","element-title");titleText.append(el("span","dot"),document.createTextNode(label));title.append(titleText,el("div","sub",loc?formatNum(1+(loc.hints?.length||0))+t(" saved locators · ")+[...new Set([loc,...(loc.hints||[])].map(g=>t(g.phase||"any")))].join(" / ")+(res?.scopeMismatch?t(" · Scope mismatch"):res?.ok?t(" · Tested"):res?.ok===false?t(" · Failed"):t(" · Saved")):required?t("Required"):t("Optional")));row.append(title,btn(loc?t("Recapture"):t("Capture"),()=>pick(role),loc?"btn":"btn primary"));card.append(row);
    if(loc){
     const controls=el("div","row");controls.append(btn(t("Test"),()=>test(role)),btn(t("+ Hint"),()=>pick(role,true)),btn(openGroups.has(role)?t("Hide hints"):t("Hints"),()=>{openGroups.has(role)?openGroups.delete(role):openGroups.add(role);render()}));card.append(controls);
     if(res)showResult(role,res,card)
     if(role==="reasoning")card.append(el("p","sub",t("Capture only the visible reasoning text, not the entire chat turn. Optional if the site exposes recognizable reasoning elements.")));
     if(role==="stop")card.append(el("p","sub",t("Recognizable Stop controls are detected automatically. Map the actual Stop button while generating if needed.")));
     if(role==="response")card.append(el("p","sub",t("Select the complete assistant text. Use ↑ / ↓ while capturing to adjust the container.")));
     if(openGroups.has(role)){
      [loc,...(loc.hints||[])].forEach((group,i)=>{
       const g=el("div","group"),top=el("div","group-top");top.append(el("span","",(i?t("Hint ")+i:t("Primary locator"))+" · "+t(group.phase||"any")),btn(t("Test"),()=>test(role,i)));g.append(top);
       const scopeRow=el("div","group-scope"),select=el("select");for(const value of ["any","home","chat"])select.append(new Option(t(value),value));select.value=group.phase||"any";select.disabled=busy;select.setAttribute("aria-label",t("Saved scope"));select.onchange=()=>setScope(role,i,select.value);scopeRow.append(el("span","",t("Saved scope")),select);g.append(scopeRow);
       const details=el("details","selector-details");details.append(el("summary","",t("Technical selectors")),el("code","",group.selectors.join("\n")));g.append(details);if(group.expected_text)g.append(el("p","sub",t("Expected text: ")+group.expected_text));
       if(i){const r=el("div","row");r.append(btn(t("Promote"),()=>changeHint(role,i,"primary")),btn("↑",()=>changeHint(role,i,"up")),btn(t("Remove"),()=>changeHint(role,i,"remove")));g.append(r)}card.append(g)
      });
      card.append(btn(t("Clear element"),()=>{if(confirm(t("Remove all locators for ")+label+"?"))void run(t("Removing element…"),()=>saveElement(role,null))},"link"));
     }
    }
    view.append(card)
  }
  const workflow=el("div","section");
  workflow.append(el("h3","",t("Reasoning presets")),el("p","",t("Start with the website menu closed. Record opening it, choosing a level, then verifying the selected indicator. Sliders and native select controls verify their recorded value automatically.")));
  const presets=el("div","preset-grid");
  for(const level of ["low","medium","high","xhigh"]){
    const name="reasoning_"+level,steps=model.workflows?.[name],verified=steps?.length&&["range","choose","verify"].includes(steps.at(-1).operation);
    const box=el("div","preset-card");box.append(el("strong","",t("Effort "+level)),el("span","sub",verified?t("Verification configured"):t("Not configured")));
    box.append(btn(steps?t("Record again"):t("Record preset"),()=>run(t("Recording action…"),async()=>{
      const recorded=await tools.record(true);
      model=await send("workflow",{name:model.name,version:model.version,action:name,steps:recorded});note(t("Preset saved. Test it before validation."));
    })));
    if(steps)box.append(btn(t("Test preset"),()=>run(t("Replaying action…"),async()=>{
      await tools.workflow({steps,value:""});note(t("Preset replay and verification succeeded"));
    })));
    presets.append(box);
  }
  workflow.append(presets,el("p","sub",t("API parameter: reasoning_effort")),el("code","preset-code",'{"reasoning_effort":"high"}'));
  workflow.append(el("h3","",t("Reusable actions")),el("p","",t("Record website controls without leaving this page. Input values are not stored.")));
  const actionRow=el("div","row"),input=el("input");input.placeholder=t("e.g. thinking_mode");input.value=actionName;input.addEventListener("input",()=>actionName=input.value);input.disabled=busy;
  actionRow.append(input,btn(t("Record"),()=>run(t("Recording action…"),async()=>{
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(actionName))throw Error(t("Enter an action name"));
    const steps=await tools.record(actionName.startsWith("reasoning_"));model=await send("workflow",{name:model.name,version:model.version,action:actionName,steps});note(t("Recorded ")+steps.length+t(" steps"));
  })));workflow.append(actionRow);
  const val=el("input");val.placeholder=t("Optional replay input");val.value=actionValue;val.addEventListener("input",()=>actionValue=val.value);val.disabled=busy;workflow.append(val);
  for(const [name,steps] of Object.entries(model.workflows||{})){const r=el("div","actionrow");r.append(el("span","",name+" · "+steps.length+t(" steps")),btn(t("Run"),()=>run(t("Replaying action…"),async()=>{await tools.workflow({steps,value:actionValue});note(t("Action completed"))})));workflow.append(r)}view.append(workflow);
  const validation=el("div","section");validation.append(el("h3","",t("Validate & activate")),el("p","",t("Runs two real website messages and checks streamed output. Use a disposable conversation.")));
  const validate=btn(t("Run validation"),()=>{if(!confirm(t("Send two validation messages to this website?")))return;void run("Validating PING / PONG…",async()=>{validationRequest=true;try{model=await send("validate",{name:model.name,version:model.version})}finally{validationRequest=false}note(model.status==="ready"?t("Model ready for API calls"):t("Validation failed. Review results."),model.status!=="ready")})},"btn primary wide");validate.disabled=busy||required!==3;validation.append(validate);
  for(const v of model.validation||[]){validation.append(el("div","valid "+(v.passed?"ok":"fail"),(v.passed?"✓ ":"× ")+v.expected+" · "+(v.error?error(v.error):(v.actual||t("No response")))+(Number.isFinite(v.duration_ms)?" · "+(v.duration_ms/1000).toLocaleString(WB_I18N.lang==="fa"?"fa-IR":"en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" "+(WB_I18N.lang==="fa"?t("seconds short"):"s"):"")))}view.append(validation);
 }
 $("close").onclick=()=>{frameSend("close").catch(e=>note(e.message,true))};
 $("min").onclick=()=>{panel.classList.toggle("collapsed");$("min").textContent=panel.classList.contains("collapsed")?"+":"−"};
 const drag=panel.querySelector("header");let start=null;
 drag.addEventListener("pointerdown",e=>{if(e.target.closest("button"))return;start={x:e.screenX,y:e.screenY};drag.setPointerCapture(e.pointerId)});
 drag.addEventListener("pointermove",e=>{if(!start)return;const dx=e.screenX-start.x,dy=e.screenY-start.y;start={x:e.screenX,y:e.screenY};frameSend("move",{dx,dy}).catch(()=>{})});
 drag.addEventListener("pointerup",()=>start=null);drag.addEventListener("pointercancel",()=>start=null);
 let resizeTimer;
 function resize(){clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{
   const header=panel.querySelector("header"),body=panel.querySelector(".body"),footer=panel.querySelector(".footer");
   const height=panel.classList.contains("collapsed")?header.offsetHeight+2:header.offsetHeight+body.scrollHeight+footer.offsetHeight+$("operation").offsetHeight+2;
   frameSend("resize",{height}).catch(()=>{});
 },60)}
 const ro=new ResizeObserver(resize);ro.observe(panel);ro.observe($("view"));ro.observe($("operation"));ro.observe($("notice"));ro.observe($("busy"));
 resize();
 async function show(){panel.classList.remove("collapsed");$("min").textContent="−";if(!busy)await run(t("Loading models…"),refresh)}
 globalThis.__wbStudio={show};
 show().catch(e=>note(e.message,true));
 frameSend("frame_ready").catch(e=>note(e.message,true));
})();
