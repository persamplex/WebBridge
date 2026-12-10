(() => {
 if (globalThis.__webbridgeAgent) return;
 globalThis.__webbridgeAgent = true;
 let cancel = null;
 const sleep = ms => new Promise(r=>setTimeout(r,ms));
 const safe = e => e && !e.closest('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete*=cc-]');
 const visible=e=>safe(e)&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible'&&!e.closest('[hidden],[aria-hidden=true]');
 let uiLang="en";const tr=x=>globalThis.WB_I18N?.translate(x,uiLang)||x;
 const roleLabels={input:"Message input",send:"Send button",response:"Assistant response",reasoning:"Visible reasoning",stop:"Stop generation",completion:"Completion indicator",new_chat:"New chat",private_chat:"Private chat",private_indicator:"Private mode indicator",condition:"Capture element"};
 const roleLabel=role=>uiLang==="fa"?tr(roleLabels[role]||role):role.replace("_"," ");
 const docId=crypto.randomUUID(),ids=new WeakMap();let seq=0,context='any';
 const control='button,a,input,textarea,select,[role=button],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=slider],[role=combobox],[contenteditable=true]';
 const esc=CSS.escape;
 const actionRoles=["send","stop","new_chat","private_chat","action_option"];
 const nativeControl='button,a[href],input[type=button],input[type=submit],[role=button],[role=link],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=tab]';
 const normalized=t=>(t||"").trim().replace(/\s+/g," ").toLowerCase();
 const actionLabel=e=>normalized(e.getAttribute("aria-label")||e.getAttribute("title")||e.getAttribute("data-tooltip")||e.innerText||"").slice(0,120);
 const controlIdentity=e=>normalized([e.getAttribute("aria-label"),e.getAttribute("title"),e.getAttribute("data-testid"),e.getAttribute("data-test"),e.innerText].filter(Boolean).join(" ")).slice(0,240);
 const blockedAction=e=>/\b(?:delete|remove|log[ -]?out|sign[ -]?out|purchase|payment|subscribe|upload|attach|microphone|voice|share)\b|حذف|خروج از حساب|پرداخت|اشتراک گذاری/iu.test(controlIdentity(e));
 const stopIdentity=e=>/\b(?:stop|cancel generation)\b|توقف|قطع پاسخ|停止/iu.test(controlIdentity(e));
 const sendIdentity=e=>/\b(?:send|submit|composer-send)\b|ارسال|发送/iu.test(controlIdentity(e));
 function customTarget(e,manual=false){
   if(!visible(e)||!(e instanceof HTMLElement)||e.matches('html,body,main,nav,header,footer,form,textarea,input,select,[contenteditable=true]')||e.closest('[data-webbridge-ui], [data-message-author-role=user], [data-message-author-role=assistant]'))return false;
   if(e.querySelector('textarea,input,select,[contenteditable=true]')||(!manual&&e.querySelector('button,a[href],[role=button]')))return false;
   const r=e.getBoundingClientRect();
   if(r.width<8||r.height<8||r.width>Math.min(innerWidth*.9,640)||r.height>180)return false;
   if(blockedAction(e))return false;
   return manual||e.hasAttribute("onclick")||typeof e.onclick==="function"||(e.hasAttribute("tabindex")&&e.tabIndex>=0)||getComputedStyle(e).cursor==="pointer";
 }
 function actionMatch(e,role,manual=false){
   if(!visible(e)||e.closest('[data-webbridge-ui]')||blockedAction(e))return false;
   if(role==="send"&&stopIdentity(e)||role==="stop"&&sendIdentity(e))return false;
   if(e.matches(nativeControl))return true;
   if(!manual&&e.closest(nativeControl))return false;
   return customTarget(e,manual);
 }
 function pickAction(e){
   const native=e.closest(nativeControl);if(native&&visible(native))return native;
   let best=null;
   for(let p=e,n=0;p&&n<7;p=p.parentElement,n++){
     if(!customTarget(p))continue;
     // Prefer a labelled/focusable wrapper over an inherited cursor on an SVG child.
     if(p.hasAttribute("aria-label")||p.hasAttribute("title")||p.hasAttribute("tabindex")||p.hasAttribute("onclick")||typeof p.onclick==="function")return p;
     if(!best||p.contains(best)&&getComputedStyle(p.parentElement||p).cursor!=="pointer")best=p;
   }
   return best||e;
 }
 const stableAttrs=["data-testid","data-test","aria-label","title","name"];
 const attrSelector=(a,v)=>"["+a+"="+JSON.stringify(v)+"]";
 function elementSignature(e){
   const anchors=[];
   for(let p=e.parentElement,n=0;p&&n<5;p=p.parentElement,n++){
     for(const a of ["data-testid","data-test","id"]){
       const v=p.getAttribute(a);if(v&&v.length<130){const anchor=attrSelector(a,v);if(anchor.length<=180){anchors.push(anchor);break}}
     }
     if(anchors.length>=5)break;
   }
   const shape=[...e.querySelectorAll("svg path,svg line,svg polyline,svg rect,svg circle")].slice(0,12).map(x=>[x.localName,x.getAttribute("d"),x.getAttribute("points"),x.getAttribute("x1"),x.getAttribute("y1"),x.getAttribute("x2"),x.getAttribute("y2"),x.getAttribute("cx"),x.getAttribute("cy"),x.getAttribute("r"),x.getAttribute("width"),x.getAttribute("height")].join(":")).join("|");
   let hash=2166136261;for(let i=0;i<shape.length;i++)hash=Math.imul(hash^shape.charCodeAt(i),16777619);
   return {label:actionLabel(e),icon:shape?(hash>>>0).toString(16):"",anchors,classes:[...e.classList].filter(x=>x.length<80&&!/^(active|selected|hover|focus|disabled)/i.test(x)).slice(0,6)};
 }
 function signatureScore(e,sig,high){
   if(!sig)return 0;
   const actual=elementSignature(e);
   const label=!!sig.label&&actual.label===sig.label,icon=!!sig.icon&&actual.icon===sig.icon;
   const anchor=(sig.anchors||[]).some(a=>{try{return !!e.parentElement?.closest(a)}catch{return false}});
   const classes=(sig.classes||[]).filter(c=>actual.classes.includes(c)).length;
   // Position/class alone is never sufficient. High sensitivity accepts an exact
   // icon within a saved ancestor, even when both tag and CSS classes change.
   if(!label&&!(high&&icon&&anchor)&&!(icon&&anchor&&classes))return 0;
   return (label?65:0)+(icon?35:0)+(anchor?25:0)+Math.min(classes*5,15);
 }
 function selectors(e,role,manual=false){
   const out=[];
   if(e.id&&(manual||!['response','reasoning'].includes(role))) out.push('#'+esc(e.id));
   for(const a of ['data-message-author-role','data-author-role','data-role','data-testid','data-test','aria-label','title','placeholder','name','role']){
     const v=e.getAttribute(a);
     if(v && v.length<150) out.push(e.localName+'['+a+'="'+v.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"]');
   }
   const classes=[...e.classList].filter(x=>x.length<80&&!/^(active|selected|hover|focus)/.test(x)).slice(0,3);
   if(classes.length) out.push(e.localName+classes.map(c=>'.'+esc(c)).join(''));
   if(role==='response'){
     const scope=e.closest('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"]');
     if(scope&&scope!==e){for(const a of ['data-message-author-role','data-author-role','data-role'])if(scope.getAttribute(a)==='assistant'){const base='['+a+'="assistant"]';if(classes.length)out.unshift(base+' '+e.localName+classes.map(c=>'.'+esc(c)).join(''));else out.unshift(base+' '+e.localName);}}
     if(e.matches('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"]'))out.unshift(...out.filter(x=>x.includes('assistant')));
     if(classes.length){const cls=e.localName+classes.map(c=>'.'+esc(c)).join('');if(!scope)out.unshift(cls);}
     if(!out.length&&e.id&&!/[0-9a-f]{6,}/i.test(e.id))out.push('#'+esc(e.id));
   }
   let path=[],p=e;
   while(p&&p!==document.body){let tag=p.localName;let n=1,q=p;while(q.previousElementSibling){q=q.previousElementSibling;if(q.localName===tag)n++}path.unshift(tag+':nth-of-type('+n+')');p=p.parentElement}
   if(manual||!['response','reasoning'].includes(role)){
     const full='body > '+path.join(' > ');
     // Never truncate CSS syntax. Prefer a short, uniquely verified ancestor path.
     if(full.length<=1000)out.push(full);
     else {
       let ancestor=e.parentElement,depth=1;
       while(ancestor&&ancestor!==document.body&&depth<path.length){
         const tail=path.slice(-depth).join(' > ');
         if(tail.length>950)break;
         const anchors=[];
         if(ancestor.id&&ancestor.id.length<150)anchors.push('#'+esc(ancestor.id));
         for(const a of stableAttrs){const v=ancestor.getAttribute(a);if(v&&v.length<150)anchors.push(ancestor.localName+attrSelector(a,v))}
         for(const anchor of anchors){
           const candidate=anchor+' > '+tail;
           if(candidate.length<=1000){try{const matches=document.querySelectorAll(candidate);if(matches.length===1&&matches[0]===e)out.push(candidate)}catch{}}
         }
         if(out.some(x=>x.length<=1000))break;
         ancestor=ancestor.parentElement;depth++;
       }
     }
   }
   return {selectors:[...new Set(out)].filter(s=>{if(!s||s.length>1000)return false;try{return [...document.querySelectorAll(s)].includes(e)}catch{return false}}).slice(0,12),tag:e.localName,role,...(actionRoles.includes(role)?{signature:elementSignature(e),custom_control:manual||!e.matches(nativeControl)}:manual?{custom_control:true}:{}),...((role==='private_indicator'||role==='action_option')&&e.innerText?.trim()?{expected_text:e.innerText.trim().replace(/\s+/g,' ').slice(0,300)}:{})};
 }
 function roleMatch(e,role,manual=false){
   if(!visible(e)||e.closest('[data-webbridge-ui]'))return false;
   if(role==="input")return e.matches('textarea,input[type=text],input:not([type]),input[type=search]')||(e.isContentEditable&&!e.parentElement?.isContentEditable);
   if(actionRoles.includes(role))return actionMatch(e,role,manual);
   if(role==="reasoning")return !e.matches("html,body,main,nav,header,footer")&&!e.closest('[data-role="user"],[data-message-author-role="user"]')&&!!(e.innerText||"").trim();
   if(role==="response")return (manual||!e.closest(control))&&!e.matches('html,body,main,nav,header,footer,[role=log]')&&!e.closest('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('textarea,[contenteditable=true],input[type=text]')&&!!(e.innerText||e.textContent||"").trim();
   return true;
 }
 // A scope is an execution constraint, not proof that the element is absent.
 // Diagnostics may inspect other scopes; execution never silently changes them.
 function resolve(loc,multiple=false,only=null,diagnostic=false){
   if(!loc?.selectors)throw Error('Missing locator');
   const groups=[loc,...(loc.hints||[])];
   let ambiguous=false,skipped=0,hidden=0,wrongRole=0,rawMatches=0;
   const inScope=g=>context==="any"||!g.phase||g.phase==="any"||g.phase===context;
   const eligible=groups.map((group,index)=>({group,index})).filter(x=>only===null||x.index===only);
   const applicable=eligible.filter(x=>inScope(x.group));
   // Preserve the saved order within a scope; a page-specific match takes precedence over a shared one.
   const ordered=only!==null?eligible:applicable.sort((a,b)=>Number(b.group.phase===context&&context!=="any")-Number(a.group.phase===context&&context!=="any")).concat(diagnostic?eligible.filter(x=>!inScope(x.group)):[]);
   for(const {group,index} of ordered){
     if(!inScope(group)&&!diagnostic&&only===null){skipped++;continue}
     let candidates=group.selectors;
     const semantic=candidates.filter(s=>!s.startsWith('body > '));
     if(semantic.length)candidates=group.custom_control&&(!loc.detection||loc.detection==='strict')?candidates:semantic;
     // Exact stable attributes can survive a div-to-textarea editor change.
     // Do not relax generic role, placeholder, class, positional or action selectors.
     const entries=candidates.map(selector=>({selector,relaxed:false}));
     if(loc.role==="input"||loc.detection!=="strict"&&loc.detection&&actionRoles.includes(loc.role)){
       for(const selector of semantic){
         const m=selector.match(/^[a-z][a-z0-9-]*(\[(?:data-testid|data-test|aria-label|title|name)="(?:[^"\\]|\\.)+"\])$/i);
         if(m)entries.push({selector:m[1],relaxed:true});
       }
     }
     for(const {selector,relaxed} of entries){
       let raw,matches;
       try{
         raw=[...document.querySelectorAll(selector)];rawMatches+=raw.length;
         matches=raw.filter(e=>{
           if(!visible(e)){hidden++;return false}
           if(!roleMatch(e,loc.role,!!group.custom_control)||(!relaxed&&group.tag&&e.localName!==group.tag)){wrongRole++;return false}
           if(actionRoles.includes(loc.role)&&loc.detection&&loc.detection!=="strict"&&group.signature){
             const sig=group.signature,actual=elementSignature(e),stable=/^#[^ ]+$|\[(?:data-testid|data-test|aria-label|title|name)=/.test(selector);
             if(sig.label&&actual.label&&sig.label!==actual.label)return false;
             if(!stable&&!signatureScore(e,sig,loc.detection==="high"))return false;
             if(!sig.label&&sig.icon&&actual.icon&&sig.icon!==actual.icon)return false;
           }
           return !group.expected_text||(e.innerText||e.textContent||"").trim().replace(/\s+/g," ")===group.expected_text;
         })
       }catch{continue}
       if((multiple&&matches.length)||matches.length===1)return {matches,selector,index,phase:group.phase||"any",currentPhase:context,scopeMismatch:!inScope(group),relaxed};
       if(matches.length>1)ambiguous=true;
     }
   }
   if(actionRoles.includes(loc.role)&&loc.detection&&loc.detection!=="strict"){
     const found=new Map(),high=loc.detection==="high";
     const candidates=[...document.querySelectorAll(nativeControl+',div,span')].slice(0,12000);
     for(const {group,index} of ordered){
       if(!inScope(group)&&!diagnostic)continue;
       if(!group.signature)continue;
       for(const e of candidates){
         if(!actionMatch(e,loc.role,false))continue;
         const score=signatureScore(e,group.signature,high);
         if(score<(high?60:75))continue;
         if(group.expected_text&&normalized(e.innerText)!==normalized(group.expected_text))continue;
         if(!found.has(e)||found.get(e).score<score)found.set(e,{e,score,index,group});
       }
     }
     const ranked=[...found.values()].sort((a,b)=>b.score-a.score);
     if(ranked.length&&(!ranked[1]||ranked[0].score-ranked[1].score>=20)){
       const {e,score,index,group}=ranked[0];
       return {matches:[e],selector:"adaptive signature",index,phase:group.phase||"any",currentPhase:context,scopeMismatch:!inScope(group),relaxed:true,confidence:Math.min(score,100),adaptive:true};
     }
     if(ranked.length>1)throw Error("Adaptive detection ambiguous; add a more specific hint");
   }
   if(only===null&&!diagnostic&&eligible.every(x=>!inScope(x.group)))throw Error('Locator is mapped to a different page; capture or enable it for this page');
   if(ambiguous)throw Error('Ambiguous locator; capture a more specific element');
   if(diagnostic&&hidden&&!wrongRole)throw Error('Element exists but is hidden on this page');
   if(diagnostic&&wrongRole)throw Error('Selector exists but does not match the required element type');
   throw Error('Element not found; add a hint or recapture');
 }
 function find(loc,multiple=false){const r=resolve(loc,multiple);return multiple?r.matches:r.matches[0]}
 function testLocator(loc,only=null,highlight=true,args=null){
   let result;
   if(loc.role==="send"&&only===null&&args?.elements?.input){try{const e=sendTarget({...args,elements:{...args.elements,send:loc}});let normal;try{normal=resolve(loc)}catch{}result=normal?.matches[0]===e?normal:{matches:[e],selector:"composer-local saved selector",index:0,phase:loc.phase,currentPhase:context,scopeMismatch:false,relaxed:false}}catch{}}
   result=result||resolve(loc,["response","reasoning"].includes(loc.role),only,true);const target=result.matches.at(-1);
   const info={index:result.index,selector:result.selector,count:result.matches.length,tag:target.localName,preview:loc.role==="response"?responseText(target).slice(0,200):loc.role==="reasoning"?(target.innerText||"").trim().slice(0,200):"",disabled:!!target.disabled||target.getAttribute("aria-disabled")==="true",phase:result.phase,currentPhase:result.currentPhase,scopeMismatch:result.scopeMismatch,relaxed:result.relaxed,adaptive:!!result.adaptive,confidence:result.confidence??null};
   if(!highlight)return info;
   target.scrollIntoView({block:"nearest",behavior:"smooth"});
   document.querySelectorAll('[data-webbridge-ui="highlight"]').forEach(x=>x.remove());
   const box=document.createElement("div");box.dataset.webbridgeUi="highlight";
   box.style.cssText="all:initial;position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #65e4c6;border-radius:6px;box-shadow:0 0 0 5px #65e4c633,0 0 25px #65e4c688;transition:opacity .25s";
   document.documentElement.append(box);
   const refresh=()=>{const r=target.getBoundingClientRect();Object.assign(box.style,{left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"})};
   refresh();const timer=setInterval(refresh,50);setTimeout(()=>{clearInterval(timer);box.style.opacity="0";setTimeout(()=>box.remove(),250)},1600);
   return info;
 }
 // Move the overlay without capturing or replaying the drag as a website action.
 function movableOverlay(panel){
   const grip=document.createElement("button");grip.type="button";grip.textContent="⠿";grip.title=tr("Drag to move");grip.setAttribute("aria-label",tr("Drag to move"));
   grip.style.cssText="flex:none;cursor:grab;touch-action:none;background:#25384b;color:#fff;border:1px solid #53667c;border-radius:5px;padding:5px 8px;font:14px system-ui";
   panel.prepend(grip);let drag=null;
   const moveTo=(x,y)=>{const r=panel.getBoundingClientRect();panel.style.transform="none";panel.style.right="auto";panel.style.left=Math.max(0,Math.min(innerWidth-r.width,x))+"px";panel.style.top=Math.max(0,Math.min(innerHeight-r.height,y))+"px"};
   grip.addEventListener("pointerdown",e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();const r=panel.getBoundingClientRect();drag={x:e.clientX-r.left,y:e.clientY-r.top};grip.setPointerCapture(e.pointerId);grip.style.cursor="grabbing"});
   grip.addEventListener("pointermove",e=>{if(drag)moveTo(e.clientX-drag.x,e.clientY-drag.y)});
   const end=()=>{drag=null;grip.style.cursor="grab"};grip.addEventListener("pointerup",end);grip.addEventListener("pointercancel",end);grip.addEventListener("lostpointercapture",end);
   grip.addEventListener("click",e=>{e.preventDefault();e.stopPropagation()});
   grip.addEventListener("keydown",e=>{const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[e.key];if(!delta)return;e.preventDefault();const r=panel.getBoundingClientRect();moveTo(r.left+delta[0],r.top+delta[1])});
 }
 function capture(role,manual=false){
   return new Promise((resolve,reject)=>{
     let selected=null,hovered=null,level=0,route=location.href;
     const box=document.createElement('div'), label=document.createElement('div'), abort=document.createElement('button'), accept=document.createElement('button');
     box.dataset.webbridgeUi='capture';label.dataset.webbridgeUi='capture';
     box.style.cssText='all:initial;transition:all 70ms ease-out;position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #53e6c6;background:#53e6c620;border-radius:4px;box-shadow:0 0 0 3px #10182850';
     label.style.cssText='all:initial;position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111b2c;color:#fff;padding:12px 16px;font:600 13px system-ui;border:1px solid #53e6c6;border-radius:12px;box-shadow:0 8px 40px #0005';
     const hint=document.createElement('span');hint.textContent=tr("WebBridge · Select ")+roleLabel(role)+tr(" · Esc to cancel");
     abort.textContent=tr("Cancel");abort.style.cssText='margin-left:10px;padding:5px 8px;background:#25384b;color:white;border:1px solid #53667c;border-radius:5px;font:12px system-ui;cursor:pointer';accept.textContent=tr("Select highlighted");accept.style.cssText='margin-left:10px;padding:5px 8px;background:#65e4c6;color:#102e28;border:0;border-radius:5px;font:600 12px system-ui;cursor:pointer';label.style.maxWidth="calc(100vw - 24px)";label.style.boxSizing="border-box";label.append(hint,accept,abort);movableOverlay(label);
     label.dir=uiLang==="fa"?"rtl":"ltr";document.documentElement.append(box,label);
     const pick=e=>manual&&role!=="input"?(e instanceof HTMLElement?e:e.closest("svg")?.parentElement||e):actionRoles.includes(role)?pickAction(e):role==="input"?(e.closest('textarea,input,[contenteditable=true],[contenteditable=plaintext-only]')||e):role==="response"?(e.closest('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],.markdown,.prose,[data-testid*="assistant"]')||e):e;
     function draw(e){selected=e;if(!roleMatch(e,role,manual)){box.style.opacity='0';hint.textContent=role==='response'?tr("Select response text, not a control · Esc to cancel"):tr(manual?"Select a small safe control · ↑ parent / ↓ child":"Select a clickable control · ↑ parent / ↓ child");return}box.style.opacity='1';const r=e.getBoundingClientRect();Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});hint.textContent=tr("WebBridge · Select ")+roleLabel(role)+tr(" · Esc to cancel")+tr(" · ↑ parent / ↓ child")}
     function move(e){if(e.target.closest('[data-webbridge-ui]'))return;if(e.target!==hovered){hovered=e.target;level=0;draw(pick(hovered))}}
     function cleanup(){clearTimeout(timer);clearInterval(watch);box.remove();label.remove();window.removeEventListener('pointermove',move,true);window.removeEventListener('click',click,true);window.removeEventListener('keydown',key,true);window.removeEventListener('pagehide',leave);cancel=null}
     function fail(msg){cleanup();reject(Error(msg))}
     function leave(){fail('Page changed. Capture again on the current page.')}
     function choose(target){if(!target||!roleMatch(target,role,manual)){hint.textContent=tr("Hover a compatible element first");return}const result=selectors(target,role,manual);if(!result.selectors.length){hint.textContent=tr("No reusable selector. Press ↑ to choose a stable response container.");return}cleanup();resolve(result)}
     function click(e){if(e.target===abort){e.preventDefault();e.stopImmediatePropagation();fail('Capture cancelled');return}if(e.target===accept){e.preventDefault();e.stopImmediatePropagation();choose(selected);return}if(e.target.closest('[data-webbridge-ui]'))return;e.preventDefault();e.stopImmediatePropagation();choose(hovered===e.target&&selected?selected:pick(e.target))}
     function key(e){if(label.contains(e.target)&&e.key!=='Escape')return;if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();fail('Capture cancelled')}else if(e.key==='Enter'&&selected){e.preventDefault();e.stopImmediatePropagation();choose(selected)}else if(hovered&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();e.stopImmediatePropagation();level=Math.max(0,level+(e.key==='ArrowUp'?1:-1));let t=pick(hovered);for(let n=0;n<level&&t.parentElement;n++)t=t.parentElement;draw(t)}}
     const timer=setTimeout(()=>fail('Capture timed out'),45000);
     const watch=setInterval(()=>{if(location.href!==route||!box.isConnected)leave()},200);
     cancel=()=>fail('Capture cancelled');
     window.addEventListener('pointermove',move,true);window.addEventListener('click',click,true);window.addEventListener('keydown',key,true);window.addEventListener('pagehide',leave,{once:true});
   });
 }
 // Exclude explicitly marked reasoning/status UI, not arbitrary prose containing the word "thinking".
 const reasoningUI='[data-role="reasoning"],[data-role="thinking"],[data-message-author-role="reasoning"],[data-testid="thinking-indicator"],[data-testid="reasoning-indicator"],[data-testid="thinking-status"],[data-testid="reasoning-status"],[data-testid="thinking-content"],[data-testid="reasoning-content"],[data-testid="reasoning-panel"],[role="status"],[role="progressbar"]';
 const transientText=text=>/^(?:thinking|reasoning|processing|generating(?: response)?|working(?: on it)?|در حال (?:تفکر|فکر کردن|پردازش|تولید پاسخ)|درحال (?:تفکر|فکر کردن|پردازش|تولید پاسخ))(?:\s*[.…]+)?$/iu.test(text.trim());
 // Remove only citation UI that has an explicit structural identity. Ordinary
 // numbers, numbered lists, footnotes in prose, and user-authored links are retained.
 const citationUI='[data-citation],[data-citation-index],[data-citation-id],[data-testid*="citation" i],[data-testid*="reference-marker" i],.citation,.citation-marker,.citation-link,.citation-badge,.inline-citation,.reference-marker,.reference-badge,.ds-citation,.ds-citation-marker';
 function isCitation(e){
   if(e.matches(citationUI))return true;
   const label=[e.getAttribute("aria-label"),e.getAttribute("title")].filter(Boolean).join(" ");
   return e.matches('sup,a,span')&&/^\s*\[?\d+\]?\s*$/.test(e.textContent||"")&&(/citation|reference|source|ارجاع|منبع/i.test(label)||e.matches('a[href^="#cite"],a[href^="#ref"],a[href^="#source"]'));
 }
 function toMarkdown(root){
   const raw=n=>n.textContent||"";
   const safeURL=h=>{if(!h)return "";try{const u=new URL(h,location.href);return ["https:","http:"].includes(u.protocol)&&!u.username&&!u.password?u.href.replace(/\(/g,"%28").replace(/\)/g,"%29"):""}catch{return ""}};
   const wrap=(t,marker)=>{const lead=t.match(/^\s*/)[0],tail=t.match(/\s*$/)[0],body=t.trim();return body?lead+marker+body+marker+tail:t};
   const fence=t=>{const runs=t.match(/`+/g)||[];return "`".repeat(Math.max(3,1+Math.max(0,...runs.map(x=>x.length))))};
   const children=n=>[...n.childNodes].map(render).join("");
   function list(n,depth=0){
     let i=Number(n.getAttribute("start")||1),out=[];
     for(const item of n.children){
       if(item.tagName!=="LI")continue;
       const marker=n.tagName==="OL"?(i++)+". ":"- ";
       const body=[...item.childNodes].filter(x=>!["UL","OL"].includes(x.tagName)).map(render).join("").trim();
       const indent=" ".repeat(depth),continuation=indent+" ".repeat(marker.length);
       out.push(indent+marker+body.replace(/\n/g,"\n"+continuation));
       for(const nested of item.children)if(["UL","OL"].includes(nested.tagName))out.push(list(nested,depth+marker.length));
     }
     return out.join("\n");
   }
   function render(n){
     if(n.nodeType===Node.TEXT_NODE)return raw(n).replace(/\s+/g," ");
     if(n.nodeType!==Node.ELEMENT_NODE)return "";
     const tag=n.tagName;
     if(tag==="BR")return "\n";
     if(tag==="PRE"){
       const code=n.querySelector("code"),text=raw(code||n).replace(/\n$/,""),f=fence(text);
       const lang=[...(code?.classList||[])].find(x=>/^language-[a-zA-Z0-9_+#.-]{1,30}$/.test(x))?.slice(9)||"";
       return "\n\n"+f+lang+"\n"+text+"\n"+f+"\n\n";
     }
     if(tag==="CODE"){
       const text=raw(n),f="`".repeat(1+Math.max(0,...(text.match(/`+/g)||[]).map(x=>x.length)));
       return f+(text.startsWith("`")||text.endsWith("`")?" "+text+" ":text)+f;
     }
     if(tag==="UL"||tag==="OL")return "\n\n"+list(n)+"\n\n";
     if(tag==="TABLE"){
       const rows=[...n.rows].map(r=>[...r.cells].map(c=>children(c).trim().replace(/\|/g,"\\|").replace(/\n+/g," ")));
       if(!rows.length)return "";
       const width=Math.max(...rows.map(r=>r.length)),line=r=>"| "+Array.from({length:width},(_,i)=>r[i]||"").join(" | ")+" |";
       const header=n.querySelector("thead")||n.rows[0].querySelector("th");
       return "\n\n"+[line(header?rows.shift():Array(width).fill("")),line(Array(width).fill("---")),...rows.map(line)].join("\n")+"\n\n";
     }
     const t=children(n);
     if(["STRONG","B"].includes(tag))return wrap(t,"**");
     if(["EM","I"].includes(tag))return wrap(t,"*");
     if(["DEL","S","STRIKE"].includes(tag))return wrap(t,"~~");
     if(tag==="A"){const href=safeURL(n.getAttribute("href")||"");return href&&t.trim()?"["+t.trim().replace(/\]/g,"\\]")+"]("+href+")":t}
     if(/^H[1-6]$/.test(tag))return "\n\n"+"#".repeat(Number(tag[1]))+" "+t.trim()+"\n\n";
     if(tag==="BLOCKQUOTE")return "\n\n"+t.trim().split("\n").map(x=>"> "+x).join("\n")+"\n\n";
     if(tag==="HR")return "\n\n---\n\n";
     if(["P","DIV","SECTION","ARTICLE","FIGCAPTION","DL","DT","DD"].includes(tag))return t.trim()?"\n\n"+t.trim()+"\n\n":"";
     return t;
   }
   // Normalize block spacing outside fenced code, leaving code indentation untouched.
   const lines=render(root).trim().split("\n"),out=[];let codeFence="";
   for(let line of lines){
     const f=line.match(/^(`{3,})/);
     if(f){if(!codeFence)codeFence=f[1];else if(f[1].length>=codeFence.length)codeFence="";out.push(line);continue}
     if(codeFence){out.push(line);continue}
     line=line.replace(/[ \t]+$/,"");
     if(!line&&out.length&&out.at(-1)==="")continue;
     out.push(line);
   }
   return out.join("\n").trim();
 }
 function responseInfo(e,extra=[]){
   if(e.closest(reasoningUI)||extra.some(x=>x===e||x.contains(e)))return {text:"",pending:visible(e)};
   const excluded='button,[role=button],script,style,svg,[hidden],[aria-hidden=true],[data-webbridge-ui],'+reasoningUI;
   const clone=e.cloneNode(true);
   const original=[...e.querySelectorAll("*")],copied=[...clone.querySelectorAll("*")];
   for(let i=original.length-1;i>=0;i--)if(extra.includes(original[i])||original[i].matches(excluded)||isCitation(original[i])||getComputedStyle(original[i]).display==="none"||getComputedStyle(original[i]).visibility==="hidden")copied[i].remove();
   // Plain unstructured elements can carry original Markdown as text. Use the
   // structural converter only where there is meaningful HTML or excluded UI.
   const structured=clone.querySelector("p,div,ul,ol,li,strong,b,em,i,a,pre,code,h1,h2,h3,h4,h5,h6,blockquote,table,br,hr,del,s");
   const text=(structured?toMarkdown(clone):original.length===clone.querySelectorAll("*").length?(e.innerText||e.textContent||""):clone.textContent||"").trim();
   if(transientText(text))return {text:"",pending:true};
   return {text,pending:!text&&[...e.querySelectorAll(reasoningUI)].some(visible)};
 }
 function responseText(e){return responseInfo(e).text}
 // Generic event-driven snapshot notification. Actual response selection remains
 // in the existing mapped snapshot reader; no network interception or site names.
 let liveWatch=null;
 function stopLiveWatch(id){
   if(!liveWatch||(id&&liveWatch.id!==id))return;
   liveWatch.observer.disconnect();clearTimeout(liveWatch.timer);liveWatch=null;
 }
 function startLiveWatch(args){
   stopLiveWatch();
   if(typeof args.watch_id!=="string")throw Error("Invalid stream watch");
   const watch={id:args.watch_id,observer:null,timer:null};
   const notify=()=>{
     if(liveWatch!==watch||watch.timer!==null)return;
     // Coalesce bursts while still waking the worker promptly.
     watch.timer=setTimeout(()=>{
       watch.timer=null;
       if(liveWatch===watch)chrome.runtime.sendMessage({type:"agent_stream_changed",id:watch.id}).catch(()=>{});
     },20);
   };
   watch.observer=new MutationObserver(notify);
   watch.observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["class","hidden","aria-hidden","aria-busy","aria-label","disabled","data-state"]});
   liveWatch=watch;
   return {watching:true};
 }

 function phaseFor(args){
   let home;try{home=new URL(args.session?.home_url||location.origin)}catch{return 'any'}
   const samePath=location.pathname.replace(/\/$/,'')===home.pathname.replace(/\/$/,'');
   const before=context;context='any';
   try{
     // Existing saved assistant response is the strongest signal, even on an unchanged URL.
     try{if(resolve(args.elements?.response,true).matches.length)return 'chat'}catch{}
     // Author markers supplied by the site itself; no guess based on arbitrary text.
     const markers='[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],[data-message-author-role="user"],[data-author-role="user"],[data-role="user"]';
     if([...document.querySelectorAll(markers)].some(e=>visible(e)&&!e.closest('[data-webbridge-ui]')))return 'chat';
     const evidence={home:0,chat:0};
     for(const loc of [args.elements?.input,args.elements?.send]){
       if(!loc)continue;
       [loc,...(loc.hints||[])].forEach((g,i)=>{
         if(g.phase==='home'||g.phase==='chat'){try{resolve(loc,false,i);evidence[g.phase]++}catch{}}
       });
     }
     if(evidence.chat>0&&evidence.home===0)return 'chat';
     if(evidence.home>0&&evidence.chat===0&&samePath)return 'home';
     // No DOM evidence: the configured empty-conversation URL is the final hint.
     return samePath?'home':'chat';
   }finally{context=before}
 }
 function autoCaptureScope(loc,args,observed){
   if(["response","reasoning"].includes(loc.role))return 'chat';
   // Stable shared composer anchors can work in both views; scoped alternatives still win.
   if(["input","send"].includes(loc.role)&&loc.selectors.some(s=>/^[a-z][a-z0-9-]*\[(?:data-testid|data-test|aria-label)=/i.test(s)))return 'any';
   return observed;
 }
 function submissionState(args){
   const snap=snapshot(args);
   const canonical=v=>normalizedComposer(v).normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const expected=canonical(args.prompt);
   let composer="missing";
   try{
     const input=find(args.elements.input),values=composerValues(input).map(canonical);
     composer=values.includes(expected)?"unchanged":values.every(v=>!v)?"empty":"changed";
   }catch{}
   const users=[...document.querySelectorAll('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid="user-message"]')].filter(e=>visible(e)&&!e.closest('[data-webbridge-ui]')&&!e.querySelector('textarea,[contenteditable=true]'));
   const roots=users.filter(e=>!users.some(x=>x!==e&&x.contains(e)));
   const matchingUsers=roots.filter(e=>canonical(e.innerText||e.textContent||"")===expected).length;
   return {doc:snap.doc,composer,matchingUsers,users:roots.length,generating:!!(snap.stop||snap.thinking),responses:snap.responses.length};
 }
 function snapshot(args){
   context=phaseFor(args);
   let matches=[];const loc=args.elements.response;
   // Collect all valid response alternatives, not only the first matching old node.
   if(loc)for(let i=0;i<1+(loc.hints||[]).length;i++){
     const g=i?loc.hints[i-1]:loc;
     if(g.phase&&g.phase!=='any'&&g.phase!==context)continue;
     try{matches.push(...resolve(loc,true,i).matches)}catch{}
   }
   const semantic=[...document.querySelectorAll('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],[data-testid="assistant-message"]')].filter(e=>roleMatch(e,"response"));
   if(args.session?.semantic_fallback!==false)matches.push(...semantic.filter(e=>!matches.some(x=>x===e||e.contains(x)||x.contains(e))));
   matches=[...new Set(matches)].filter(e=>!matches.some(x=>x!==e&&x.contains(e))).sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
   let explicit=[];
   const reasoning=args.elements.reasoning;
   if(reasoning)for(let i=0;i<1+(reasoning.hints||[]).length;i++){
     const g=i?reasoning.hints[i-1]:reasoning;
     if(g.phase&&g.phase!=="any"&&g.phase!==context)continue;
     try{explicit.push(...resolve(reasoning,true,i).matches)}catch{}
   }
   // A generic paragraph locator captured during thinking can also match every final
   // answer. Only exclude nested text when its reasoning identity is independently clear.
   const reasoningIdentity='[data-role="reasoning"],[data-role="thinking"],[data-message-author-role="reasoning"],[data-testid*="reasoning" i],[data-testid*="thinking" i],[class*="reasoning" i],[class*="thinking" i]';
   explicit=[...new Set(explicit)].filter(e=>{
     if(e.closest('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]'))return false;
     const overlap=matches.some(m=>m===e||m.contains(e)||e.contains(m));
     if(overlap&&!e.closest(reasoningIdentity))return false;
     if(matches.some(m=>e===m||e.contains(m)))return false;
     return true;
   });
   const reasoningNodes=[...new Set([...explicit,...matches.flatMap(e=>[...e.querySelectorAll(reasoningUI)].filter(x=>!x.matches('[role="status"],[role="progressbar"],[data-testid$="-indicator"],[data-testid$="-status"]')))])]
     .filter(e=>visible(e)&&!e.closest('[data-role="user"],[data-message-author-role="user"],[data-webbridge-ui]'));
   const reasoningRows=reasoningNodes.filter(e=>!reasoningNodes.some(x=>x!==e&&x.contains(e))).map(e=>{
     if(!ids.has(e))ids.set(e,++seq);
     const text=(e.innerText||"").trim();
     return {id:ids.get(e),text:transientText(text)?"":text.slice(0,100000)}
   }).filter(x=>x.text);
   const observed=matches.slice(-100).map(e=>{if(!ids.has(e))ids.set(e,++seq);const info=responseInfo(e,explicit);return {id:ids.get(e),text:info.text.slice(0,500000),pending:info.pending}});
   const responses=observed.filter(x=>x.text).map(({id,text})=>({id,text}));
   const selectorStates=Object.create(null);
   for(const rule of args.fallback?.rules||[])if(rule.enabled)for(const group of rule.groups||[])for(const c of group.conditions||[])if(["exists","missing"].includes(c.kind)&&c.selector&&!Object.hasOwn(selectorStates,c.selector)){
     try{selectorStates[c.selector]=[...document.querySelectorAll(c.selector)].some(e=>visible(e)&&!e.closest("[data-webbridge-ui]"))}catch{selectorStates[c.selector]=null}
   }
   let complete=null;try{const e=find(args.elements.completion);if(!ids.has(e))ids.set(e,++seq);complete=String(ids.get(e))}catch{}
   const stop=stopControl(args);
   if(stop&&!ids.has(stop))ids.set(stop,++seq);
   return {doc:docId,phase:context,responses,selectorStates,reasoning:reasoningRows.slice(-100),thinking:observed.at(-1)?.pending===true,assistantMarkers:semantic.length,responseCandidates:matches.length,stop:stop?String(ids.get(stop)):null,stopNamed:!!stop&&/(?:\bstop\b|توقف|قطع پاسخ)/iu.test([stop.getAttribute("data-testid"),stop.getAttribute("aria-label"),stop.getAttribute("title"),stop.innerText].filter(Boolean).join(" ")),complete,url:location.href};
 } 
 function sendTarget(args){
   const loc=args.elements?.send;if(!loc)throw Error("Missing locator");
   const input=find(args.elements.input);
   const usable=e=>actionMatch(e,"send",true)&&!isStopState(e,args);
   const groups=[loc,...(loc.hints||[])].filter(g=>!g.phase||g.phase==="any"||g.phase===context||context==="any");
   const strong=s=>!/^body\s*>/.test(s)&&!/^[a-z][a-z0-9-]*\[role=["']button["']\]$/i.test(s)&&(/\.(?:[^.\s]+)|#|\[(?:data-testid|data-test|aria-label|title|name)=/.test(s));
   for(let p=input.parentElement,depth=0;p&&depth<7&&p!==document.body;p=p.parentElement,depth++){
     if(p.querySelectorAll('textarea,[contenteditable=true]').length>1)break;
     for(const g of groups){
       for(const selector of g.selectors.filter(strong)){
         let matches;try{matches=[...p.querySelectorAll(selector)].filter(e=>usable(e)&&(e.localName===g.tag||["adaptive","high"].includes(loc.detection))&&(!g.signature?.label||!actionLabel(e)||g.signature.label===actionLabel(e))&&(!g.signature?.icon||elementSignature(e).icon===g.signature.icon)&&(!g.expected_text||normalized(e.innerText)===normalized(g.expected_text)))}catch{continue}
         if(matches.length===1)return matches[0];
         if(matches.length>1)break;
       }
     }
   }
   const e=find(loc);
   if(!usable(e))throw Error("Send target rejected: "+JSON.stringify({label:actionLabel(e),id:e.id,classes:e.getAttribute("class"),disabled:!!e.disabled,stopIdentity:stopIdentity(e),sendIdentity:sendIdentity(e),stopIcon:knownStopIcon(e,args.elements.stop),sendIcon:knownStopIcon(e,args.elements.send),stopState:isStopState(e,args),actionMatch:actionMatch(e,"send",true)}));
   return e;
 }
 function stopControl(args){
   let send=null;try{send=sendTarget(args)}catch{}
   const identity=e=>[e.getAttribute("data-testid"),e.getAttribute("aria-label"),e.getAttribute("title"),e.innerText].filter(Boolean).join(" ");
   const active=e=>visible(e)&&!e.disabled&&e.getAttribute("aria-disabled")!=="true";
   const named=e=>/(?:^|[\s_-])(?:stop(?:[\s_-](?:generating|generation|response))?|cancel generation)(?:$|[\s_-])|توقف (?:تولید|پاسخ)|قطع پاسخ/iu.test(identity(e))&&!/stop recording|stop listening|stop voice/i.test(identity(e));
   const candidates=[...document.querySelectorAll('button[data-testid="composer-stop"],button[aria-label="Stop generating" i],button[aria-label="Stop generation" i],button[aria-label="Stop response" i],[role="button"][aria-label="Stop generating" i],button[aria-label="توقف تولید پاسخ"]')].filter(e=>active(e)&&named(e));
   if(candidates.length===1)return candidates[0];
   try{
     const match=resolve(args.elements.stop),e=match.matches[0];
     if(!named(e)){
       if(sendIdentity(e))return null;
       const stopIcon=knownStopIcon(e,args.elements.stop);
       const sendIcon=knownStopIcon(e,args.elements.send);
       if(stopIcon&&!sendIcon)return active(e)?e:null;
       if(!/^#[^ ]+$|\[(?:data-testid|data-test|aria-label|title)=/.test(match.selector))return null;
     }
     if(!active(e)||/\bsend\b|composer-send|ارسال/iu.test(identity(e))||(!named(e)&&send===e))return null;
     return e;
   }catch{return null}
 }
 function stopGeneration(args){
   // Clicking on cancellation is intentionally stricter than observing a manually mapped marker.
   const e=stopControl(args);
   if(!e)return {stopped:false};
   const identity=[e.getAttribute("data-testid"),e.getAttribute("aria-label"),e.getAttribute("title"),e.innerText].filter(Boolean).join(" ");
   if(!/\bstop\b|cancel generation|توقف|قطع پاسخ/iu.test(identity)||/recording|listening|voice|ارسال|\bsend\b/iu.test(identity))return {stopped:false};
   e.click();return {stopped:true};

 }
 // Rich editors represent line breaks as paragraphs or BR nodes. Compare
 // their logical plain text, not the concatenated DOM textContent.
 const normalizedComposer=value=>String(value??"").replace(/\r\n?/g,"\n").replace(/\u00a0/g," ");
 function composerValues(input){
   if(!input.isContentEditable)return [input.value??""];
   const block=e=>e.nodeType===1&&/^(P|DIV|LI|PRE|BLOCKQUOTE|H[1-6])$/.test(e.tagName);
   function read(node){
     if(node.nodeType===3)return node.nodeValue||"";
     if(node.nodeType!==1)return "";
     if(node.matches("br"))return node.matches(".ProseMirror-trailingBreak")?"":"\n";
     if(node.matches("[contenteditable=false]"))return node.textContent||"";
     // An empty paragraph's sole BR is an editor placeholder, not content.
     if(node.childNodes.length===1&&node.firstChild?.nodeName==="BR"&&(node===input||block(node)))return "";
     let out="",priorBlock=false,seen=false;
     for(const child of node.childNodes){
       if(child.nodeType!==1&&child.nodeType!==3)continue;
       const isBlock=block(child),part=read(child);
       if(seen&&(isBlock||priorBlock))out+="\n";
       out+=part;priorBlock=isBlock;seen=true;
     }
     return out;
   }
   const structured=read(input);
   // Text nodes containing literal LF can coexist with rendered block nodes.
   // Do not accept textContent if it would discard structural line breaks.
   const values=[structured];
   if(!input.querySelector("p,div,li,pre,blockquote,h1,h2,h3,h4,h5,h6,br"))values.push(input.textContent||"");
   return [...new Set(values)];
 }
 function composerMatches(input,prompt){
   return composerValues(input).some(v=>normalizedComposer(v)===normalizedComposer(prompt));
 }
 function composerMismatch(input,prompt){
   const expected=normalizedComposer(prompt),actual=normalizedComposer(composerValues(input)[0]);
   let i=0;while(i<expected.length&&i<actual.length&&expected[i]===actual[i])i++;
   return "Composer text changed before submission; message not sent (expected="+expected.length+", actual="+actual.length+", first_difference="+i+")";
 }
 function selectComposer(input){
   input.focus();
   const selection=window.getSelection(),range=document.createRange();
   range.selectNodeContents(input);selection.removeAllRanges();selection.addRange(range);
 }
 const richEditor=e=>e.matches(".ProseMirror,.tiptap,[data-lexical-editor=true],[data-slate-editor=true]");
 function setNativeValue(input,value){
   input.focus();
   const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
   Object.getOwnPropertyDescriptor(proto,"value").set.call(input,value);
   input.dispatchEvent(new Event("input",{bubbles:true}));
   input.dispatchEvent(new Event("change",{bubbles:true}));
 }
 function emptyComposer(input){
   return composerMatches(input,"")&&!input.querySelector('[contenteditable=false],img,video,audio,iframe');
 }
 async function waitForEmpty(args,original){
   // Controlled editors may replace the editable root or restore their state.
   // Require two consecutive empty reads before allowing a new insertion.
   let streak=0;
   for(let i=0;i<8;i++){
     let current;try{current=find(args.elements.input)}catch{}
     if(current&&emptyComposer(current)){
       if(++streak>=2)return current;
     }else streak=0;
     await sleep(40);
   }
   return null;
 }
 async function clearComposer(args,input){
   if(emptyComposer(input))return input;
   if(!input.isContentEditable){
     setNativeValue(input,"");
     const current=await waitForEmpty(args,input);
     if(current)return current;
     throw Error("Could not clear previous composer text; message not sent");
   }
   // Explicit deletion is essential: some paste handlers ignore the DOM selection
   // and append to the editor's existing document.
   selectComposer(input);
   try{document.execCommand("delete",false,null)}catch{}
   let current=await waitForEmpty(args,input);
   if(current)return current;
   input=find(args.elements.input);
   selectComposer(input);
   try{input.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,composed:true,inputType:"deleteContentBackward"}))}catch{}
   current=await waitForEmpty(args,input);
   if(current)return current;
   input=find(args.elements.input);
   if(!richEditor(input)){
     input.textContent="";
     input.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"deleteContentBackward"}));
     current=await waitForEmpty(args,input);
     if(current)return current;
   }
   throw Error("Could not clear previous composer text; message not sent");
 }
 // One full document replacement. Avoid execCommand("insertText"):
 // some rich editors commit the first paragraph and discard the remainder.
 function replaceEditableDocument(input,text){
    input.focus();
    input.textContent = text;
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text
    }));
  }
  async function writeComposer(input,prompt,args){
    const target=String(prompt).replace(/\r\n?/g,"\n");
    if(!input.isContentEditable){setNativeValue(input,target);return "native_value"}
    if(!input.isConnected||!safe(input))throw Error("Composer unavailable; message not sent");
    replaceEditableDocument(input,target);
    return "document_replace";
  }
  async function composerDigest(text){
   if(!crypto.subtle)return null;
   const bytes=new TextEncoder().encode(normalizedComposer(text));
   return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
 }
 async function composerCheck(input,prompt){
   const expected=normalizedComposer(prompt);
   const values=composerValues(input).map(normalizedComposer);
   const actual=values.find(v=>v===expected)??values[0]??"";
   const canonical=v=>v.normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const exact=actual===expected;
   const equivalent=canonical(actual)===canonical(expected);
   let count=0,first=-1,samples=[];
   for(let i=0;i<Math.max(expected.length,actual.length);i++){
     if(expected[i]===actual[i])continue;
     count++;if(first<0)first=i;
     if(samples.length<8)samples.push([i,expected.charCodeAt(i)||null,actual.charCodeAt(i)||null]);
   }
   const allowed=exact|| (actual.trim().length>0 && (equivalent || (actual.length===expected.length && count<=Math.min(32,Math.max(1,Math.floor(expected.length*0.001))))));
   const detail={allowed,exact,equivalent,expected:expected.length,actual:actual.length,first_difference:first,differing_positions:count,samples,expected_hash:await composerDigest(expected),actual_hash:await composerDigest(actual)};
   if(!exact)console.warn("WebBridge composer verification",detail);
   if(!allowed)throw Error("Composer verification failed; message not sent "+JSON.stringify(detail));
   return detail;
 }
 async function composerHashMatches(input,prompt){return (await composerCheck(input,prompt)).allowed}
 async function prepare(args){
   context=phaseFor(args);
   const started=performance.now(),input=find(args.elements.input),baseline=snapshot(args),snapshotMs=Math.round(performance.now()-started);
   if(baseline.stop||baseline.thinking)throw Error('Website is still generating. Wait or stop it before sending another message.');
   if(input.disabled||input.readOnly)throw Error('Input unavailable');
   const pasteStart=performance.now();
   const cleared=await clearComposer(args,input);
   const insertMethod=await writeComposer(cleared,args.prompt,args);
   // Wait briefly for the editor framework to commit the transaction.
   // Do not click Send if the actual message differs, even after normalizing line breaks.
   // Give DOM observers and controlled editors time to accept or reject the
   // document. Re-read the mapped root; do not retry an insertion.
   await sleep(150);
   context=phaseFor(args);
   let current=find(args.elements.input);
   await composerCheck(current,args.prompt);
   await sleep(150);
   context=phaseFor(args);current=find(args.elements.input);
   const verification=await composerCheck(current,args.prompt);
   return {...baseline,submission:submissionState(args),verification,insert_method:insertMethod,prepare_ms:Math.round(performance.now()-started),snapshot_ms:snapshotMs,paste_ms:Math.round(performance.now()-pasteStart)};
 }
 function isStopState(e,args){
   if(stopIdentity(e)||e.matches(".is-generating,[data-state=generating]"))return true;
   if(sendIdentity(e))return false;
   return knownStopIcon(e,args.elements.stop)&&!knownStopIcon(e,args.elements.send);
 }
 function knownStopIcon(e,loc){
   if(!loc)return false;
   const sig=elementSignature(e);
   return !!sig.icon&&[loc,...(loc.hints||[])].some(g=>g.signature?.icon===sig.icon&&g.signature?.icon);
 }
 async function submit(args){
   let lastError="";
   for(let i=0;i<35;i++){
     context=phaseFor(args);let e;
     try{e=sendTarget(args)}catch(err){lastError=err.message}
     if(e&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!isStopState(e,args)&&!e.closest('[inert]')&&getComputedStyle(e).pointerEvents!=='none'){
       // Resolve again immediately before clicking. A framework may have swapped
       // the icon/control after filling the composer. Never acknowledge a vanished target.
       let current;try{current=sendTarget(args)}catch(err){lastError=err.message;await sleep(100);continue}
       if(current!==e||!e.isConnected){await sleep(100);continue}
       const input=find(args.elements.input);
       const verification=await composerCheck(input,args.prompt);
       if(!input.isConnected||!e.isConnected||sendTarget(args)!==e||find(args.elements.input)!==input)throw Error("Composer or Send control changed during verification; message not sent");
       if(stopControl(args))throw Error("Website is still generating; message not sent");
       await composerCheck(input,args.prompt);
       // Hashing is asynchronous. Recheck the exact target and composer after it.
       if(!input.isConnected||!e.isConnected||sendTarget(args)!==e||find(args.elements.input)!==input||e.disabled||e.getAttribute("aria-disabled")==="true"||isStopState(e,args)||stopControl(args))throw Error("Composer or Send control changed during verification; message not sent");
       e.click();
       return {clicked:true,verification};
     }
     await sleep(100);
   }
   throw Error('Send control not found or disabled on current page'+(lastError?': '+lastError:''));
 }
 async function chat(args,id){
   const elements=args.elements, input=find(elements.input), send=find(elements.send);
   if(!safe(input)||!safe(send))throw Error('Protected element');
   if(!(input.matches('textarea,input[type=text],input:not([type]),input[type=search]')||input.isContentEditable))throw Error('Input is not a supported text field');
   if(input.disabled||input.readOnly)throw Error('Input unavailable');
   const old=new Map();try{for(const e of find(elements.response,true))old.set(e,e.innerText||e.textContent||'')}catch{}
   let aborted=false;cancel=()=>{aborted=true};
   let observer, last='',changed=Date.now(), started=Date.now(), signal=false;
   function read(){
     let candidates;try{candidates=find(elements.response,true)}catch{return ''}
     const e=candidates.at(-1), t=(e.innerText||e.textContent||'').trim(), prev=(old.get(e)||'').trim();
     if(!old.has(e))return t;
     if(t===prev)return '';
     if(prev&&t.startsWith(prev))return t.slice(prev.length).trimStart();
     return '';
   }
   const emit=()=>{const t=read();if(t&&t!==last){last=t;changed=Date.now();chrome.runtime.sendMessage({type:'agent_delta',id,text:t}).catch(()=>{})}};
   try{
     observer=new MutationObserver(()=>{signal=true});observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','aria-busy','hidden']});
     const cleared=await clearComposer(args,input);
     await writeComposer(cleared,args.prompt,args);
     const current=find(elements.input);
     if(!await composerHashMatches(current,args.prompt))throw Error(composerMismatch(current,args.prompt));
     for(let i=0;i<30&&send.disabled;i++)await sleep(100);
     if(aborted)throw Error('Cancelled before submission');
     if(send.disabled||send.getAttribute('aria-disabled')==='true')throw Error('Send button disabled');
     send.click();
     let sawStop=false;
     while(Date.now()-started<90000){
       if(aborted)throw Error('Cancelled; website generation may continue');
       if(signal){signal=false;emit()}
       let stopping=false; if(elements.stop){try{stopping=!!find(elements.stop);sawStop=sawStop||stopping}catch{}}
       let complete=false;if(elements.completion){try{complete=!!find(elements.completion)}catch{}}
       if(last&&Date.now()-changed>1200&&(complete||(sawStop&&!stopping)||(!elements.stop&&!elements.completion&&Date.now()-changed>4000)))return last;
       await sleep(120);
     }
     throw Error('Response completion timed out');
   }finally{observer?.disconnect();cancel=null}
 }
 const sliderSelector='input[type=range],[role=slider]';
 const optionSelector='button,a,[role=button],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=tab],input[type=checkbox],input[type=radio]';
 const verifyAttrs=["aria-valuetext","aria-valuenow","aria-checked","aria-selected","aria-pressed","data-state"];
 const valueOf=(e,attr)=>attr==="class"?[...e.classList].sort().join(" "):attr==="text"?(e.innerText||e.textContent||"").trim().replace(/\s+/g," "):e.getAttribute(attr);
 const sliderValue=e=>e.matches('input[type=range]')?e.value:e.getAttribute('aria-valuenow');
 function record(preset=false,manual=false){
   return new Promise((resolve,reject)=>{
     const steps=[];let route=location.href,custom=manual,pointerCaptured=false;
     const overlay=document.createElement("div");overlay.dataset.webbridgeUi="record";
     overlay.style.cssText="position:fixed;top:15px;right:15px;z-index:2147483647;background:#132134;color:#e9f2fb;border:1px solid #65e4c6;border-radius:12px;padding:12px;font:13px system-ui;box-shadow:0 6px 25px #0006;display:flex;align-items:center;gap:12px;max-width:90vw";
     const label=document.createElement("span");
     const makeButton=(text)=>{const b=document.createElement("button");b.type="button";b.textContent=tr(text);b.style.cssText="background:#65e4c6;color:#102e28;border:0;border-radius:7px;padding:8px;cursor:pointer";return b};
     const done=makeButton("Finish"),abort=makeButton("Cancel"),customButton=makeButton("Capture custom control");
     const refresh=()=>{customButton.setAttribute("aria-pressed",String(custom));customButton.style.background=custom?"#65e4c6":"#344d60";customButton.style.color=custom?"#102e28":"white";label.textContent=steps.length?tr("● Recording · ")+steps.length+tr(" steps"):tr("Click website controls to record actions.");done.disabled=false;done.style.opacity=steps.length?"1":".65"};
     overlay.style.setProperty("pointer-events","auto","important");overlay.style.flexWrap="wrap";overlay.style.boxSizing="border-box";overlay.append(label,customButton,done,abort);movableOverlay(overlay);overlay.dir=uiLang==="fa"?"rtl":"ltr";document.documentElement.append(overlay);refresh();
     const add=(e,operation,extra={},role="action")=>{
       if(steps.length>=50||!safe(e)||overlay.contains(e)||e.closest("[data-webbridge-ui]")||!visible(e))return false;
       const target=selectors(e,role,custom||!!(preset&&!e.matches(nativeControl)&&e.closest(optionSelector)));if(!target.selectors.length){label.textContent=tr("No reusable selector. Choose a stable control.");return false}
       if(operation==="range"&&steps.at(-1)?.operation==="range"&&JSON.stringify(steps.at(-1).target.selectors)===JSON.stringify(target.selectors))steps.pop();
       steps.push({operation,target,...extra});refresh();return true;
     };
     const range=e=>{const value=sliderValue(e);if(value!==null&&Number.isFinite(Number(value)))add(e,"range",{fixed_value:String(value)})};
     const captureClick=e=>{
       if(!e.isTrusted||overlay.contains(e.target))return false;
       if(e.target.closest(sliderSelector))return;
       const outer=e.target.closest(optionSelector);
       let t=outer||pickAction(e.target);
       if(preset&&outer?.matches('[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option]')){
         for(let child=e.target;child&&child!==outer;child=child.parentElement){
           if(!customTarget(child,true))continue;
           const named=child.getAttribute("aria-label")||child.getAttribute("data-testid")||child.getAttribute("title");
           const interactive=child.hasAttribute("tabindex")||child.hasAttribute("onclick")||typeof child.onclick==="function"||getComputedStyle(child).cursor==="pointer"&&getComputedStyle(child.parentElement).cursor!=="pointer";
           if(named&&interactive||interactive&&child.innerText?.trim()){t=child;break}
         }
       }
       if(t&&actionMatch(t,"action_option",custom||!!(preset&&outer&&t!==outer))){
         const r=t.getBoundingClientRect();
         const point=preset&&(e.type==="pointerdown"||e.detail!==0)&&r.width>0&&r.height>0?{click_x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),click_y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))}:{};
         return add(t,"click",point,preset&&steps.length?"action_option":"action");
       }
       else if(custom){const exact=e.target instanceof HTMLElement?e.target:e.target.closest("svg")?.parentElement;if(exact&&customTarget(exact,true))return add(exact,"click",{},preset&&steps.length?"action_option":"action");}
       else label.textContent=tr("Custom control not recorded. Enable Capture custom control.");

     };
     // Some menu libraries open and replace the trigger on pointerdown, before click.
     // Capture the original locator while it still exists; do not record the same gesture twice.
     const down=e=>{
       pointerCaptured=false;
       if(!preset||!e.isTrusted||e.button!==0||!e.isPrimary||overlay.contains(e.target))return;
       pointerCaptured=!!captureClick(e);
     };
     const click=e=>{
       if(preset&&pointerCaptured&&e.detail!==0){pointerCaptured=false;return}
       pointerCaptured=false;captureClick(e);
     };
     const pointerCancel=()=>{pointerCaptured=false};
     const change=e=>{if(!e.isTrusted)return;if(e.target.matches('input[type=range]'))range(e.target);else if(e.target.matches("select")){if(preset)add(e.target,"choose",{fixed_value:e.target.value});else add(e.target,"select")}else if(!preset&&e.target.matches("textarea,input[type=text],input:not([type]),input[type=search]"))add(e.target,"fill")};
     const pointer=e=>{const target=e.target.closest('[role=slider]');if(target)setTimeout(()=>{if(overlay.isConnected)range(target)},120)};
     const key=e=>{if(e.key==="Escape"){cleanup();reject(Error("Recording cancelled"));return}if(!e.isTrusted||overlay.contains(e.target))return;if(e.target.matches(sliderSelector)){if(e.target.matches('[role=slider]'))setTimeout(()=>{if(overlay.isConnected)range(e.target)},120);return}if(!preset&&["Enter","Tab","ArrowDown","ArrowUp"].includes(e.key))add(e.target,"key",{key:e.key})};
     function cleanup(){clearTimeout(timer);clearInterval(watch);overlay.remove();window.removeEventListener("click",click,true);window.removeEventListener("pointerdown",down,true);window.removeEventListener("pointercancel",pointerCancel,true);document.removeEventListener("change",change,true);document.removeEventListener("pointerup",pointer,true);document.removeEventListener("keydown",key,true);window.removeEventListener("pagehide",leave);cancel=null}
     function leave(){cleanup();reject(Error("Page changed. Capture again on the current page."))}
     done.addEventListener("click",()=>{
       if(!steps.length){label.textContent=tr("Record at least one action first");return}
       cleanup();resolve(steps)
     });
     customButton.addEventListener("click",()=>{custom=!custom;refresh()});
     abort.addEventListener("click",()=>{cleanup();reject(Error("Recording cancelled"))});
     const timer=setTimeout(()=>{cleanup();reject(Error("Recording timed out"))},75000);
     const watch=setInterval(()=>{if(location.href!==route||!overlay.isConnected)leave()},200);
     cancel=()=>{cleanup();reject(Error("Recording cancelled"))};
     window.addEventListener("click",click,true);window.addEventListener("pointerdown",down,true);window.addEventListener("pointercancel",pointerCancel,true);document.addEventListener("change",change,true);document.addEventListener("pointerup",pointer,true);document.addEventListener("keydown",key,true);window.addEventListener("pagehide",leave,{once:true});
   });
 }
 // A named reasoning preset may share an identical control across Home and Chat.
 // Cross-scope replay is limited to unique exact semantic selectors, never positional/class fallbacks.
 function workflowTarget(step,args){
   const loc=step.target;
   // A named menu opener can display the currently selected model or effort.
   // Its visible text is state, not identity. Only accept a unique exact
   // accessible label on a safe menu item, never a generic role/class match.
   if(args.reasoning_preset&&step.operation==="click"&&loc.role==="action_option"&&loc.expected_text){
     const semantic=loc.selectors.filter(s=>/^[a-z][a-z0-9-]*\[aria-label="Select model"\]$/i.test(s));
     for(const selector of semantic){
       try{
         const matches=[...document.querySelectorAll(selector)].filter(e=>visible(e)&&safe(e)&&actionMatch(e,loc.role,!!loc.custom_control)&&e.matches('[role=menuitem]')&&!e.matches('[aria-checked],[aria-selected]'));
         if(matches.length===1&&(!loc.phase||loc.phase==="any"||loc.phase===context))return matches[0];
       }catch{}
     }
   }
   try{return find(loc)}catch(original){
     if(!args.reasoning_preset)throw original;
     const groups=[loc,...(loc.hints||[])];
     for(const g of groups){
       const selectors=g.selectors.filter(s=>/^[a-z][a-z0-9-]*\[(?:data-testid|data-test|aria-label)="[^"]+"\]$/i.test(s));
       if(!selectors.length)continue;
       try{
         const e=find({...loc,...g,selectors,phase:"any",hints:[]});
         if(safe(e)&&e.matches('button,[role=button],input[type=range],[role=slider],select,[role=option],[role=menuitemradio],[role=radio]'))return e;
       }catch{}
     }
     throw original;
   }
 }
 // Read-only state probe. Never return page text, input values or cookies.
 function workflowProbe(args){
   const step=args.step;
   try{
     const e=workflowTarget(step,args);
     if(!safe(e)||!visible(e))return {available:false};
     return {available:true,expanded:e.getAttribute("aria-expanded"),selected:e.getAttribute("aria-checked")==="true"||e.getAttribute("aria-selected")==="true"||e.getAttribute("aria-pressed")==="true"||e.getAttribute("data-state")==="checked",
       matches:step.operation==="range"?sliderValue(e)!==null&&Number(sliderValue(e))===Number(step.fixed_value):
         step.operation==="choose"?e.matches("select")&&e.value===step.fixed_value:
         step.operation==="verify"?valueOf(e,step.check)===step.fixed_value:false};
   }catch(e){return {available:false,reason:e.message}}
 }
 async function workflow(args){
   let aborted=false;cancel=()=>{aborted=true};
   try{
     if(!Array.isArray(args.steps)||args.steps.length>50)throw Error("Invalid workflow");
     for(const [index,step] of args.steps.entries()){
       if(args.reasoning_preset&&step.operation==="click"&&["range","choose"].includes(args.steps[index+1]?.operation)&&workflowProbe({...args,step:args.steps[index+1]}).available)continue;
       if(aborted)throw Error("Workflow cancelled");
       let e,why="Element not found";
       for(let n=0;n<30;n++){if(aborted)throw Error("Workflow cancelled");try{e=workflowTarget(step,args);break}catch(err){why=err.message;await sleep(100)}}
       if(!e||!safe(e))throw Error("Action target missing or protected: "+why+" (page: "+context+")");
       if(args.reasoning_preset&&["range","choose","verify"].includes(step.operation)&&workflowProbe({...args,step}).matches)continue;
       if(step.operation!=="verify"&&(e.disabled||e.getAttribute("aria-disabled")==="true"))throw Error("Action target disabled");
       e.scrollIntoView({block:"nearest"});
       if(step.operation==="verify"){
         let matched=false;
         for(let n=0;n<20;n++){if(aborted)throw Error("Workflow cancelled");try{e=workflowTarget(step,args);if(valueOf(e,step.check)===step.fixed_value){matched=true;break}}catch{}await sleep(100)}
         if(!matched)throw Error("Recorded selection could not be verified");
       }else if(step.operation==="range"){
         if(!e.matches(sliderSelector))throw Error("Invalid slider target");
         const wanted=Number(step.fixed_value);
         if(!Number.isFinite(wanted))throw Error("Invalid slider value");
         if(e.matches('input[type=range]')){
           Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,String(wanted));
           e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));
         }else{
           // Accessible custom sliders often implement keyboard controls. Never assume a click selected the right value.
           e.focus();const direction=Number(sliderValue(e))<wanted?"ArrowRight":"ArrowLeft";
           for(let n=0;n<50&&Number(sliderValue(e))!==wanted;n++){
             const prior=sliderValue(e);e.dispatchEvent(new KeyboardEvent("keydown",{key:direction,bubbles:true}));e.dispatchEvent(new KeyboardEvent("keyup",{key:direction,bubbles:true}));await sleep(70);
             if(sliderValue(e)===prior)break;
           }
         }
         await sleep(220);
         e=workflowTarget(step,args);
         if(sliderValue(e)===null||Number(sliderValue(e))!==wanted)throw Error("Recorded slider value could not be verified");
       }else if(step.operation==="choose"){
         if(!e.matches("select")||![...e.options].some(o=>o.value===step.fixed_value&&!o.disabled))throw Error("Recorded option unavailable");
         Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,step.fixed_value);
         e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));await sleep(220);
         if(workflowTarget(step,args).value!==step.fixed_value)throw Error("Recorded selection could not be verified");
       }else if(step.operation==="click"){if(step.target.custom_control&&!actionMatch(e,"action_option",true))throw Error("Recorded custom control is no longer safe");if(args.reasoning_preset&&Number.isFinite(step.click_x)&&Number.isFinite(step.click_y)&&e.matches("[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option]")){
           const r=e.getBoundingClientRect(),x=r.left+step.click_x*r.width,y=r.top+step.click_y*r.height;
           const hit=document.elementFromPoint(x,y);
           if(!hit||!e.contains(hit)||!safe(hit)||blockedAction(hit)||hit.closest("[data-webbridge-ui]"))throw Error("Recorded click point is obscured or unavailable");
           const init={bubbles:true,cancelable:true,composed:true,view:window,clientX:x,clientY:y,button:0,buttons:1,pointerType:"mouse",pointerId:1,isPrimary:true};
           const down=hit.dispatchEvent(new PointerEvent("pointerdown",init));
           if(down&&hit.isConnected)hit.dispatchEvent(new MouseEvent("mousedown",init));
           await sleep(60);
           if(hit.isConnected&&visible(hit)){
             hit.dispatchEvent(new PointerEvent("pointerup",{...init,buttons:0}));
             if(hit.isConnected)hit.dispatchEvent(new MouseEvent("mouseup",{...init,buttons:0}));
             if(hit.isConnected&&visible(hit))hit.dispatchEvent(new MouseEvent("click",{...init,buttons:0,detail:1}));
           }
         }else if(args.reasoning_preset&&(e.hasAttribute("aria-haspopup")||e.hasAttribute("aria-expanded")||e.matches("[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option]")||step.target.custom_control&&e.closest("[role=menu]"))){
           const before=e.getAttribute("aria-expanded"),state=e.getAttribute("data-state");
           const init={bubbles:true,cancelable:true,composed:true,pointerType:"mouse",pointerId:1,isPrimary:true,button:0,buttons:1};
           const allowed=e.dispatchEvent(new PointerEvent("pointerdown",init));
           await sleep(70);
           if(e.isConnected&&visible(e)){
             const checked=e.getAttribute("aria-checked"),selected=e.getAttribute("aria-selected");
             const up=e.dispatchEvent(new PointerEvent("pointerup",{...init,buttons:0}));
             await sleep(30);
             if(e.isConnected&&visible(e)&&allowed&&up&&e.getAttribute("aria-expanded")===before&&e.getAttribute("data-state")===state&&e.getAttribute("aria-checked")===checked&&e.getAttribute("aria-selected")===selected)e.click();
           }
         }else e.click()}
       else if(step.operation==="fill"){
         if(!e.matches("textarea,input[type=text],input:not([type]),input[type=search]")&&!e.isContentEditable)throw Error("Invalid text target");
         if(e.isContentEditable)e.textContent=args.value;else{const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(e,args.value)}
         e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));
       }else if(step.operation==="select"){
         if(!e.matches("select"))throw Error("Invalid select target");
         if(![...e.options].some(o=>o.value===args.value))throw Error("Option not found");
         e.value=args.value;e.dispatchEvent(new Event("change",{bubbles:true}));
       }else if(step.operation==="key"&&["Enter","Escape","Tab","ArrowDown","ArrowUp"].includes(step.key)){
         e.focus();e.dispatchEvent(new KeyboardEvent("keydown",{key:step.key,bubbles:true}));e.dispatchEvent(new KeyboardEvent("keyup",{key:step.key,bubbles:true}));
       }else if(step.operation==="scroll")e.scrollBy(0,step.direction>0?300:-300);
       else throw Error("Unsupported operation");
       await sleep(220);
     }
     return {status:"completed",steps:args.steps.length};
   }finally{cancel=null}
 }
 function health(args){
   const elements={};for(const [role,locator] of Object.entries(args.elements||{})){
     try{find(locator,role==="response");elements[role]="available"}catch(e){elements[role]=e.message}
   }
   const suggestions={};
   if(args.suggest===true)for(const [role,loc] of Object.entries(args.elements||{})){
     if(elements[role]==="available"||(!actionRoles.includes(role)&&role!=="input"&&role!=="response"))continue;
     try{
       let candidate;
       if(role==="response"){
         const candidates=[...document.querySelectorAll('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"]')].filter(e=>roleMatch(e,"response"));
         if(candidates.length!==1)continue;candidate=candidates[0];
       }else{
         if(actionRoles.includes(role)&&!loc.signature)continue;
         candidate=find({...loc,detection:"adaptive"});
       }
       if(!safe(candidate)||!roleMatch(candidate,role,false))continue;
       const hint=selectors(candidate,role,false);
       hint.selectors=hint.selectors.filter(s=>/^[a-z][a-z0-9-]*\[(?:data-testid|data-test|aria-label|title|name|data-message-author-role|data-author-role|data-role)="[^"]+"\]$/i.test(s));
       if(!hint.selectors.length)continue;
       const exact=find({...hint,phase:context,detection:"strict",hints:[]});
       if(exact===candidate)suggestions[role]={selectors:hint.selectors,tag:hint.tag,phase:context,validated:true};
     }catch{}
   }
   const session_status=args.session_probe===true?(elements.input!=="available"&&[...document.querySelectorAll('input[type=password],input[autocomplete=current-password]')].some(visible)?"possible_login_required":"unknown"):undefined;
   return {status:Object.values(elements).every(v=>v==="available")?"ready":"degraded",elements,origin:location.origin,...(args.suggest===true?{suggestions}:{}),...(session_status?{session_status}:{})};
 }
 globalThis.__wbTools={capture,testLocator,record,workflow,health,busy:()=>!!cancel,cancel:()=>cancel?.()};
 chrome.runtime.onMessage.addListener((m,s,reply)=>{
   if(s.id!==chrome.runtime.id)return;
   if(m.type==="studio_local"){
     uiLang=m.language==="fa"?"fa":"en";
     context=m.data?.session?phaseFor(m.data):m.data?.phase||"any";
     if(cancel){reply({error:"Tab is busy"});return}
     let work;
     try{
       if(m.operation==="local_capture"){
         const observed=phaseFor(m.data);
         work=capture(m.data.role,!!m.data.manual).then(loc=>({...loc,phase:m.data.captureScope==="auto"?autoCaptureScope(loc,m.data,observed):m.data.captureScope||"any"}));
       }
       else if(m.operation==="local_test")work=Promise.resolve(testLocator(m.data.locator,m.data.index,m.data.highlight,m.data));
       else if(m.operation==="local_phase")work=Promise.resolve(phaseFor(m.data));
       else if(m.operation==="local_record"){
         const observed=phaseFor(m.data);
         work=record(!!m.data.preset,!!m.data.manual).then(steps=>steps.map(step=>({...step,target:{...step.target,phase:m.data.captureScope==="auto"?observed:m.data.captureScope||"any"}})));
       }
       else if(m.operation==="local_workflow")work=workflow(m.data);
       else throw Error("Unsupported Studio operation");
       Promise.resolve(work).then(result=>reply({result}),e=>reply({error:e.message}));
     }catch(e){reply({error:e.message})}
     return true;
   }
   if(m.type==='agent_cancel'){stopLiveWatch();cancel?.();return}
   if(m.type==='agent_stop_generation'){try{context=phaseFor(m.args);reply({result:stopGeneration(m.args)})}catch(e){reply({error:e.message})}return}
   if(m.type!=='agent_command')return;
   uiLang=m.language==="fa"?"fa":"en";
   context=m.args?.session?phaseFor(m.args):'any';
   if(cancel&&m.command!=='chat_snapshot'){reply({error:'Tab is busy'});return}
   if(m.command==='stream_watch_start'||m.command==='stream_watch_stop'){try{reply({result:m.command==='stream_watch_start'?startLiveWatch(m.args):(stopLiveWatch(m.args.watch_id),{watching:false})})}catch(e){reply({error:e.message})}return}
   const task=(m.command==='chat_ready'||m.command==='idle_ready')?Promise.resolve((()=>{const snap=snapshot(m.args);let reason="";try{const input=find(m.args.elements.input);if(input.disabled||input.readOnly)reason="input_disabled";else if(snap.stop||snap.thinking)reason="generation_active";else if(snap.responses.length)reason="existing_response";else if(m.command==="idle_ready"){if(phaseFor(m.args)!=="home")reason="not_home";else if(m.args.elements.private_indicator&&health(m.args).elements.private_indicator==="available")reason="private_active"}}catch{reason="input_missing"}return {ready:!reason,reason}})()):m.command==='chat_prepare'?prepare(m.args):m.command==='chat_submit'?submit(m.args):m.command==='submission_state'?Promise.resolve(submissionState(m.args)):m.command==='chat_snapshot'?Promise.resolve(snapshot(m.args)):m.command==='capture'?capture(m.args.role):m.command==='chat'?chat(m.args,m.id):m.command==='record'?record():m.command==='workflow_probe'?Promise.resolve(workflowProbe(m.args)):m.command==='workflow'?workflow(m.args):m.command==='health'?Promise.resolve(health(m.args)):Promise.reject(Error('Unsupported command'));
   task.then(result=>reply({result}),e=>reply({error:e.message}));return true;
 });
})();
