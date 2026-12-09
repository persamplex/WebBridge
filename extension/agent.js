(() => {
 if (globalThis.__webbridgeAgent) return;
 globalThis.__webbridgeAgent = true;
 let cancel = null;
 const sleep = ms => new Promise(r=>setTimeout(r,ms));
 const safe = e => e && !e.closest('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete*=cc-]');
 const visible=e=>safe(e)&&e.getClientRects().length>0;
 const esc=CSS.escape;
 function selectors(e,role){
   const out=[];
   if(e.id) out.push('#'+esc(e.id));
   for(const a of ['data-testid','data-test','aria-label','placeholder','name','role']){
     const v=e.getAttribute(a);
     if(v && v.length<150) out.push(e.localName+'['+a+'="'+v.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"]');
   }
   const classes=[...e.classList].filter(x=>x.length<80&&!/^(active|selected|hover|focus)/.test(x)).slice(0,3);
   if(classes.length) out.push(e.localName+classes.map(c=>'.'+esc(c)).join(''));
   if(role==='response'&&classes.length){const cls=e.localName+classes.map(c=>'.'+esc(c)).join('');out.unshift(cls);}
   let path=[],p=e;
   while(p&&p!==document.body){let tag=p.localName;let n=1,q=p;while(q.previousElementSibling){q=q.previousElementSibling;if(q.localName===tag)n++}path.unshift(tag+':nth-of-type('+n+')');p=p.parentElement}
   out.push('body > '+path.join(' > '));
   return {selectors:[...new Set(out)].filter(s=>{try{return [...document.querySelectorAll(s)].includes(e)}catch{return false}}),tag:e.localName,role};
 }
 function roleMatch(e,role){
   if(!visible(e)||e.closest('[data-webbridge-ui]'))return false;
   if(role==="input")return e.matches('textarea,input[type=text],input:not([type]),input[type=search]')||e.isContentEditable;
   if(["send","stop","new_chat"].includes(role))return e.matches('button,[role=button],a,input[type=button],input[type=submit]')||!!e.closest('button,[role=button],a,input[type=button],input[type=submit]');
   return true;
 }
 function resolve(loc,multiple=false,only=null){
   if(!loc?.selectors)throw Error('Missing locator');
   const groups=[loc,...(loc.hints||[])];
   let ambiguous=false;
   for(let i=0;i<groups.length;i++){
     if(only!==null&&i!==only)continue;
     const group=groups[i];
     let candidates=group.selectors;
     const semantic=candidates.filter(s=>!s.startsWith('body > '));
     if(semantic.length)candidates=semantic;
     for(const selector of candidates){
       let matches;
       try{matches=[...document.querySelectorAll(selector)].filter(e=>roleMatch(e,loc.role)&&(!group.tag||e.localName===group.tag))}catch{continue}
       if(multiple&&matches.length)return {matches,selector,index:i};
       if(matches.length===1)return {matches,selector,index:i};
       if(matches.length>1)ambiguous=true;
     }
   }
   throw Error(ambiguous?'Ambiguous locator; capture a more specific element':'Element not found; add a hint or recapture');
 }
 function find(loc,multiple=false){const r=resolve(loc,multiple);return multiple?r.matches:r.matches[0]}
 function testLocator(loc,only=null,highlight=true){
   const result=resolve(loc,loc.role==="response",only);
   const target=result.matches.at(-1);
   if(!highlight)return {index:result.index,selector:result.selector,count:result.matches.length,tag:target.localName,disabled:!!target.disabled||target.getAttribute("aria-disabled")==="true"};
   target.scrollIntoView({block:"nearest",behavior:"smooth"});
   const box=document.createElement("div");box.dataset.webbridgeUi="highlight";
   box.style.cssText="position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #65e4c6;border-radius:6px;box-shadow:0 0 0 5px #65e4c633,0 0 25px #65e4c688;transition:opacity .25s";
   document.documentElement.append(box);
   const refresh=()=>{const r=target.getBoundingClientRect();Object.assign(box.style,{left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"})};
   refresh();const timer=setInterval(refresh,50);setTimeout(()=>{clearInterval(timer);box.style.opacity="0";setTimeout(()=>box.remove(),250)},1600);
   return {index:result.index,selector:result.selector,count:result.matches.length,tag:target.localName,disabled:!!target.disabled||target.getAttribute("aria-disabled")==="true"};
 }
 function capture(role){
   return new Promise((resolve,reject)=>{
     let selected=null;
     const box=document.createElement('div'), label=document.createElement('div');
     box.dataset.webbridgeUi='capture';label.dataset.webbridgeUi='capture';
     box.style.cssText='transition:all 70ms ease-out;position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #53e6c6;background:#53e6c620;border-radius:4px;box-shadow:0 0 0 3px #10182850';
     label.style.cssText='position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111b2c;color:#fff;padding:14px 20px;font:600 14px system-ui;border:1px solid #53e6c6;border-radius:12px;pointer-events:none;box-shadow:0 8px 40px #0005';
     label.textContent='WebBridge · Select '+role.replace('_',' ')+' · Esc to cancel';
     document.documentElement.append(box,label);
     const pick=e=>["send","stop","new_chat"].includes(role)?(e.closest('button,[role=button],a,input[type=button],input[type=submit]')||e):role==="input"?(e.closest('textarea,input,[contenteditable=true],[contenteditable=plaintext-only]')||e):e;
     function move(e){selected=pick(e.target);if(!roleMatch(selected,role))return;let r=selected.getBoundingClientRect();Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'})}
     function cleanup(){clearTimeout(timer);box.remove();label.remove();document.removeEventListener('pointermove',move,true);document.removeEventListener('click',click,true);document.removeEventListener('keydown',key,true);cancel=null}
     function click(e){e.preventDefault();e.stopImmediatePropagation();const target=pick(e.target);if(!roleMatch(target,role)){return}const result=selectors(target,role);cleanup();resolve(result)}
     function key(e){if(e.key==='Escape'){e.preventDefault();cleanup();reject(Error('Capture cancelled'))}}
     const timer=setTimeout(()=>{cleanup();reject(Error('Capture timed out'))},75000);
     cancel=()=>{cleanup();reject(Error('Capture cancelled'))};
     document.addEventListener('pointermove',move,true);document.addEventListener('click',click,true);document.addEventListener('keydown',key,true);
   });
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
     const label=document.createElement("span");label.textContent="● Recording · 0 steps";
     const done=document.createElement("button");done.textContent="Finish";done.style.cssText="background:#65e4c6;color:#102e28;border:0;border-radius:7px;padding:8px;cursor:pointer";
     overlay.append(label,done);document.documentElement.append(overlay);
     const add=(e,operation,extra={})=>{
       if(steps.length>=50||!safe(e)||overlay.contains(e)||e.closest("[data-webbridge-ui]")||!visible(e))return;
       steps.push({operation,target:selectors(e,"action"),...extra});label.textContent="● Recording · "+steps.length+" steps";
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
     if(cancel){reply({error:"Tab is busy"});return}
     let work;
     try{
       if(m.operation==="local_capture")work=capture(m.data.role);
       else if(m.operation==="local_test")work=Promise.resolve(testLocator(m.data.locator,m.data.index,m.data.highlight));
       else if(m.operation==="local_record")work=record();
       else if(m.operation==="local_workflow")work=workflow(m.data);
       else throw Error("Unsupported Studio operation");
       Promise.resolve(work).then(result=>reply({result}),e=>reply({error:e.message}));
     }catch(e){reply({error:e.message})}
     return true;
   }
   if(m.type==='agent_cancel'){cancel?.();return}
   if(m.type!=='agent_command')return;
   if(cancel){reply({error:'Tab is busy'});return}
   const task=m.command==='capture'?capture(m.args.role):m.command==='chat'?chat(m.args,m.id):m.command==='record'?record():m.command==='workflow'?workflow(m.args):m.command==='health'?Promise.resolve(health(m.args)):Promise.reject(Error('Unsupported command'));
   task.then(result=>reply({result}),e=>reply({error:e.message}));return true;
 });
})();
