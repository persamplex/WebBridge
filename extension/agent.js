(() => {
 if (globalThis.__webbridgeAgent) return;
 globalThis.__webbridgeAgent = true;
 let cancel = null;
 const sleep = ms => new Promise(r=>setTimeout(r,ms));
 const safe = e => e && !e.closest('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete*=cc-]');
 const visible=e=>safe(e)&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible'&&!e.closest('[hidden],[aria-hidden=true]');
 let uiLang="en";const tr=x=>globalThis.WB_I18N?.translate(x,uiLang)||x;
 const roleLabels={input:"Message input",send:"Send button",response:"Assistant response",stop:"Stop generation",completion:"Completion indicator",new_chat:"New chat",private_chat:"Private chat",private_indicator:"Private mode indicator"};
 const roleLabel=role=>uiLang==="fa"?tr(roleLabels[role]||role):role.replace("_"," ");
 const docId=crypto.randomUUID(),ids=new WeakMap();let seq=0,context='any';
 const control='button,a,input,textarea,select,[role=button],[role=menuitem],[role=combobox],[contenteditable=true]';
 const esc=CSS.escape;
 function selectors(e,role){
   const out=[];
   if(e.id&&role!=='response') out.push('#'+esc(e.id));
   for(const a of ['data-message-author-role','data-author-role','data-role','data-testid','data-test','aria-label','placeholder','name','role']){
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
   if(role!=='response')out.push('body > '+path.join(' > '));
   return {selectors:[...new Set(out)].filter(s=>{try{return [...document.querySelectorAll(s)].includes(e)}catch{return false}}),tag:e.localName,role,...(role==='private_indicator'&&e.innerText?.trim()?{expected_text:e.innerText.trim().replace(/\s+/g,' ').slice(0,300)}:{})};
 }
 function roleMatch(e,role){
   if(!visible(e)||e.closest('[data-webbridge-ui]'))return false;
   if(role==="input")return e.matches('textarea,input[type=text],input:not([type]),input[type=search]')||(e.isContentEditable&&!e.parentElement?.isContentEditable);
   if(["send","stop","new_chat","private_chat"].includes(role))return e.matches('button,[role=button],a,input[type=button],input[type=submit]')||!!e.closest('button,[role=button],a,input[type=button],input[type=submit]');
   if(role==="response")return !e.closest(control)&&!e.matches('html,body,main,nav,header,footer,[role=log]')&&!e.closest('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('textarea,[contenteditable=true],input[type=text]')&&!!(e.innerText||e.textContent||"").trim();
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
     if(semantic.length)candidates=semantic;
     // Exact stable attributes can survive a div-to-textarea editor change.
     // Do not relax generic role, placeholder, class, positional or action selectors.
     const entries=candidates.map(selector=>({selector,relaxed:false}));
     if(loc.role==="input"){
       for(const selector of semantic){
         const m=selector.match(/^[a-z][a-z0-9-]*(\[(?:data-testid|data-test|aria-label|name)="(?:[^"\\]|\\.)+"\])$/i);
         if(m)entries.push({selector:m[1],relaxed:true});
       }
     }
     for(const {selector,relaxed} of entries){
       let raw,matches;
       try{
         raw=[...document.querySelectorAll(selector)];rawMatches+=raw.length;
         matches=raw.filter(e=>{
           if(!visible(e)){hidden++;return false}
           if(!roleMatch(e,loc.role)||(!relaxed&&group.tag&&e.localName!==group.tag)){wrongRole++;return false}
           return !group.expected_text||(e.innerText||e.textContent||"").trim().replace(/\s+/g," ")===group.expected_text;
         })
       }catch{continue}
       if((multiple&&matches.length)||matches.length===1)return {matches,selector,index,phase:group.phase||"any",currentPhase:context,scopeMismatch:!inScope(group),relaxed};
       if(matches.length>1)ambiguous=true;
     }
   }
   if(only===null&&!diagnostic&&eligible.every(x=>!inScope(x.group)))throw Error('Locator is mapped to a different page; capture or enable it for this page');
   if(ambiguous)throw Error('Ambiguous locator; capture a more specific element');
   if(diagnostic&&hidden&&!wrongRole)throw Error('Element exists but is hidden on this page');
   if(diagnostic&&wrongRole)throw Error('Selector exists but does not match the required element type');
   throw Error('Element not found; add a hint or recapture');
 }
 function find(loc,multiple=false){const r=resolve(loc,multiple);return multiple?r.matches:r.matches[0]}
 function testLocator(loc,only=null,highlight=true){
   const result=resolve(loc,loc.role==="response",only,true),target=result.matches.at(-1);
   const info={index:result.index,selector:result.selector,count:result.matches.length,tag:target.localName,preview:loc.role==="response"?responseText(target).slice(0,200):"",disabled:!!target.disabled||target.getAttribute("aria-disabled")==="true",phase:result.phase,currentPhase:result.currentPhase,scopeMismatch:result.scopeMismatch,relaxed:result.relaxed};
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
 function capture(role){
   return new Promise((resolve,reject)=>{
     let selected=null,hovered=null,level=0,route=location.href;
     const box=document.createElement('div'), label=document.createElement('div'), abort=document.createElement('button'), accept=document.createElement('button');
     box.dataset.webbridgeUi='capture';label.dataset.webbridgeUi='capture';
     box.style.cssText='all:initial;transition:all 70ms ease-out;position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #53e6c6;background:#53e6c620;border-radius:4px;box-shadow:0 0 0 3px #10182850';
     label.style.cssText='all:initial;position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111b2c;color:#fff;padding:12px 16px;font:600 13px system-ui;border:1px solid #53e6c6;border-radius:12px;box-shadow:0 8px 40px #0005';
     const hint=document.createElement('span');hint.textContent=tr("WebBridge · Select ")+roleLabel(role)+tr(" · Esc to cancel");
     abort.textContent=tr("Cancel");abort.style.cssText='margin-left:10px;padding:5px 8px;background:#25384b;color:white;border:1px solid #53667c;border-radius:5px;font:12px system-ui;cursor:pointer';accept.textContent=tr("Select highlighted");accept.style.cssText='margin-left:10px;padding:5px 8px;background:#65e4c6;color:#102e28;border:0;border-radius:5px;font:600 12px system-ui;cursor:pointer';label.append(hint,accept,abort);
     label.dir=uiLang==="fa"?"rtl":"ltr";document.documentElement.append(box,label);
     const pick=e=>["send","stop","new_chat","private_chat"].includes(role)?(e.closest(control)||e):role==="input"?(e.closest('textarea,input,[contenteditable=true],[contenteditable=plaintext-only]')||e):role==="response"?(e.closest('[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],.markdown,.prose,[data-testid*="assistant"]')||e):e;
     function draw(e){selected=e;if(!roleMatch(e,role)){box.style.opacity='0';hint.textContent=role==='response'?tr("Select response text, not a control · Esc to cancel"):tr("Select a compatible element · Esc to cancel");return}box.style.opacity='1';const r=e.getBoundingClientRect();Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});hint.textContent=tr("WebBridge · Select ")+roleLabel(role)+tr(" · Esc to cancel")+(role==='response'?tr(" · ↑ parent / ↓ child"):'')}
     function move(e){if(e.target.closest('[data-webbridge-ui]'))return;if(e.target!==hovered){hovered=e.target;level=0;draw(pick(hovered))}}
     function cleanup(){clearTimeout(timer);clearInterval(watch);box.remove();label.remove();window.removeEventListener('pointermove',move,true);window.removeEventListener('click',click,true);window.removeEventListener('keydown',key,true);window.removeEventListener('pagehide',leave);cancel=null}
     function fail(msg){cleanup();reject(Error(msg))}
     function leave(){fail('Page changed. Capture again on the current page.')}
     function choose(target){if(!target||!roleMatch(target,role)){hint.textContent=tr("Hover a compatible element first");return}const result=selectors(target,role);if(!result.selectors.length){hint.textContent=tr("No reusable selector. Press ↑ to choose a stable response container.");return}cleanup();resolve(result)}
     function click(e){if(e.target===abort){e.preventDefault();e.stopImmediatePropagation();fail('Capture cancelled');return}if(e.target===accept){e.preventDefault();e.stopImmediatePropagation();choose(selected);return}if(e.target.closest('[data-webbridge-ui]'))return;e.preventDefault();e.stopImmediatePropagation();choose(hovered===e.target&&selected?selected:pick(e.target))}
     function key(e){if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();fail('Capture cancelled')}else if(e.key==='Enter'&&selected){e.preventDefault();e.stopImmediatePropagation();choose(selected)}else if(role==='response'&&hovered&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();e.stopImmediatePropagation();level=Math.max(0,level+(e.key==='ArrowUp'?1:-1));let t=pick(hovered);for(let n=0;n<level&&t.parentElement;n++)t=t.parentElement;draw(t)}}
     const timer=setTimeout(()=>fail('Capture timed out'),45000);
     const watch=setInterval(()=>{if(location.href!==route||!box.isConnected)leave()},200);
     cancel=()=>fail('Capture cancelled');
     window.addEventListener('pointermove',move,true);window.addEventListener('click',click,true);window.addEventListener('keydown',key,true);window.addEventListener('pagehide',leave,{once:true});
   });
 }
 function responseText(e){
   const clone=e.cloneNode(true);
   clone.querySelectorAll('button,[role=button],script,style,svg,[aria-hidden=true],[data-webbridge-ui]').forEach(x=>x.remove());
   // innerText on the real node preserves line breaks; clone removes controls.
   if(!e.querySelector('button,[role=button],svg,[aria-hidden=true]'))return (e.innerText||e.textContent||'').trim();
   const parts=[];
   function walk(n){if(n.nodeType===Node.TEXT_NODE){parts.push(n.textContent);return}if(n.nodeType!==Node.ELEMENT_NODE)return;const block=/^(P|DIV|LI|PRE|H[1-6]|BLOCKQUOTE|BR|TR)$/.test(n.tagName);if(block)parts.push('\n');n.childNodes.forEach(walk);if(block)parts.push('\n')}
   walk(clone);return parts.join('').replace(/\n{3,}/g,'\n\n').trim();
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
   if(loc.role==="response")return 'chat';
   // Stable shared composer anchors can work in both views; scoped alternatives still win.
   if(["input","send"].includes(loc.role)&&loc.selectors.some(s=>/^[a-z][a-z0-9-]*\[(?:data-testid|data-test)=/i.test(s)))return 'any';
   return observed;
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
   matches=[...new Set(matches)].filter(e=>!matches.some(x=>x!==e&&x.contains(e))).sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
   const responses=matches.slice(-100).map(e=>{if(!ids.has(e))ids.set(e,++seq);return {id:ids.get(e),text:responseText(e).slice(0,500000)}}).filter(x=>x.text);
   function marker(role){try{const e=find(args.elements[role]);if(role==='stop'&&(e.disabled||e.getAttribute('aria-disabled')==='true'))return null;if(!ids.has(e))ids.set(e,++seq);return String(ids.get(e))}catch{return null}}
   return {doc:docId,phase:context,responses,stop:marker('stop'),complete:marker('completion'),url:location.href};
 }
 async function prepare(args){
   context=phaseFor(args);
   const baseline=snapshot(args),input=find(args.elements.input);
   if(baseline.stop)throw Error('Website is still generating. Wait or stop it before sending another message.');
   if(input.disabled||input.readOnly)throw Error('Input unavailable');
   input.focus();
   if(input.isContentEditable){input.textContent=args.prompt;input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:args.prompt}))}
   else{const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,args.prompt);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}
   return baseline;
 }
 async function submit(args){
   for(let i=0;i<35;i++){
     context=phaseFor(args);let e;
     try{e=find(args.elements.send)}catch{}
     if(e&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'){
       const timer=setTimeout(()=>{cancel=null;if(e.isConnected)e.click()},30);
       cancel=()=>{clearTimeout(timer);cancel=null};
       return {submitted:true}
     }
     await sleep(100);
   }
   throw Error('Send control not found or disabled on current page');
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
     input.focus();
     if(input.isContentEditable){input.textContent=args.prompt;input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:args.prompt}))}
     else{const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,args.prompt);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}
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
 function record(){
   return new Promise((resolve,reject)=>{
     const steps=[];
     const overlay=document.createElement("div");overlay.dataset.webbridgeUi="record";
     overlay.style.cssText="position:fixed;top:15px;right:15px;z-index:2147483647;background:#132134;color:#e9f2fb;border:1px solid #65e4c6;border-radius:12px;padding:12px;font:13px system-ui;box-shadow:0 6px 25px #0006;display:flex;align-items:center;gap:12px";
     const label=document.createElement("span");label.textContent=tr("● Recording · ")+0+tr(" steps");
     const done=document.createElement("button");done.textContent=tr("Finish");done.style.cssText="background:#65e4c6;color:#102e28;border:0;border-radius:7px;padding:8px;cursor:pointer";
     overlay.append(label,done);overlay.dir=uiLang==="fa"?"rtl":"ltr";document.documentElement.append(overlay);
     const add=(e,operation,extra={})=>{
       if(steps.length>=50||!safe(e)||overlay.contains(e)||e.closest("[data-webbridge-ui]")||!visible(e))return;
       steps.push({operation,target:selectors(e,"action"),...extra});label.textContent=tr("● Recording · ")+steps.length+tr(" steps");
     };
     const click=e=>{if(!e.isTrusted)return;const t=e.target.closest("button,a,[role=button],select,input[type=checkbox],input[type=radio]");if(t&&!t.matches("select"))add(t,"click")};
     const change=e=>{if(!e.isTrusted)return;if(e.target.matches("select"))add(e.target,"select");else if(e.target.matches("textarea,input[type=text],input:not([type]),input[type=search]"))add(e.target,"fill")};
     const key=e=>{if(e.key==="Escape"){cleanup();reject(Error("Recording cancelled"));return}if(e.isTrusted&&["Enter","Tab","ArrowDown","ArrowUp"].includes(e.key))add(e.target,"key",{key:e.key})};
     function cleanup(){clearTimeout(timer);overlay.remove();document.removeEventListener("click",click,true);document.removeEventListener("change",change,true);document.removeEventListener("keydown",key,true);cancel=null}
     done.addEventListener("click",()=>{cleanup();resolve(steps)});
     const timer=setTimeout(()=>{cleanup();reject(Error("Recording timed out"))},75000);
     cancel=()=>{cleanup();reject(Error("Recording cancelled"))};
     document.addEventListener("click",click,true);document.addEventListener("change",change,true);document.addEventListener("keydown",key,true);
   });
 }
 async function workflow(args){
   let aborted=false;cancel=()=>{aborted=true};
   try{
     if(!Array.isArray(args.steps)||args.steps.length>50)throw Error("Invalid workflow");
     for(const step of args.steps){
       if(aborted)throw Error("Workflow cancelled");
       let e;
       for(let n=0;n<30;n++){try{e=find(step.target);break}catch{await sleep(100)}}
       if(!e||!safe(e))throw Error("Action target missing or protected");
       if(e.disabled||e.getAttribute("aria-disabled")==="true")throw Error("Action target disabled");
       e.scrollIntoView({block:"nearest"});
       if(step.operation==="click")e.click();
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
   return {status:Object.values(elements).every(v=>v==="available")?"ready":"degraded",elements,origin:location.origin};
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
         work=capture(m.data.role).then(loc=>({...loc,phase:m.data.captureScope==="auto"?autoCaptureScope(loc,m.data,observed):m.data.captureScope||"any"}));
       }
       else if(m.operation==="local_test")work=Promise.resolve(testLocator(m.data.locator,m.data.index,m.data.highlight));
       else if(m.operation==="local_phase")work=Promise.resolve(phaseFor(m.data));
       else if(m.operation==="local_record"){
         const observed=phaseFor(m.data);
         work=record().then(steps=>steps.map(step=>({...step,target:{...step.target,phase:m.data.captureScope==="auto"?observed:m.data.captureScope||"any"}})));
       }
       else if(m.operation==="local_workflow")work=workflow(m.data);
       else throw Error("Unsupported Studio operation");
       Promise.resolve(work).then(result=>reply({result}),e=>reply({error:e.message}));
     }catch(e){reply({error:e.message})}
     return true;
   }
   if(m.type==='agent_cancel'){cancel?.();return}
   if(m.type!=='agent_command')return;
   uiLang=m.language==="fa"?"fa":"en";
   context=m.args?.session?phaseFor(m.args):'any';
   if(cancel&&m.command!=='chat_snapshot'){reply({error:'Tab is busy'});return}
   const task=m.command==='chat_prepare'?prepare(m.args):m.command==='chat_submit'?submit(m.args):m.command==='chat_snapshot'?Promise.resolve(snapshot(m.args)):m.command==='capture'?capture(m.args.role):m.command==='chat'?chat(m.args,m.id):m.command==='record'?record():m.command==='workflow'?workflow(m.args):m.command==='health'?Promise.resolve(health(m.args)):Promise.reject(Error('Unsupported command'));
   task.then(result=>reply({result}),e=>reply({error:e.message}));return true;
 });
})();
