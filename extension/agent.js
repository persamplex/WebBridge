(() => {
 if (globalThis.__webbridgeAgent) return;
 globalThis.__webbridgeAgent = true;
 let cancel = null,manualControl=false;
 function requireAutomation(){if(manualControl)throw Error("manual_control: Tab released for manual control")}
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
 const assistantSelector='[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],[data-testid="assistant-message"]';
 const userSelector='[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]';
 const answerBlocks='p,pre,code,ul,ol,table,blockquote,h1,h2,h3,h4,h5,h6,hr';
 // Accessible author headings are explicit role evidence even on sites
 // without data-author-role attributes. No host or generated class names.
 function conversationRegion(e){
   for(let p=e;p&&p!==document.body;p=p.parentElement){
     if(p.matches('[role="log"]'))return p;
     if(p.matches('[role="region"],section,main')&&/^(?:conversation|chat|messages|transcript|conversation history|chat history|گفتگو|گفت‌وگو|مکالمه)$/iu.test((p.getAttribute("aria-label")||"").trim()))return p;
   }
   return null;
 }
 function headingAuthor(h){
   if(!h?.matches('h1,h2,h3,h4,h5,h6,[role="heading"]')||
      !h.matches('.sr-only,.visually-hidden,.screen-reader-only,[aria-label]')||
      !conversationRegion(h))return null;
   const label=(h.getAttribute("aria-label")||h.textContent||"").trim().replace(/\s+/g," ");
   if(/^(?:you|user|human)\s+(?:said|wrote)\s*:|^(?:شما|کاربر)\s*(?:گفتید|گفت)\s*[:：]/iu.test(label))return "user";
   if(/^(?:assistant|chatgpt|ai|bot|copilot|claude|gemini)\s+(?:said|wrote)\s*:|^(?:دستیار|هوش مصنوعی)\s*(?:گفت|پاسخ داد)\s*[:：]/iu.test(label))return "assistant";
   return null;
 }
 function headingOwner(e){
   for(let p=e;p&&p!==document.body;p=p.parentElement){
     const h=p.previousElementSibling,author=headingAuthor(h);
     if(author)return {author,root:p,region:conversationRegion(h)};
     if(p.matches('[role="region"],[role="log"]'))break;
   }
   return null;
 }
 let snapshotMemo=null;
 function headingMessages(){
   if(snapshotMemo?.headings)return snapshotMemo.headings;
   const out=[];
   for(const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')){
     const author=headingAuthor(h),root=h.nextElementSibling;
     if(!author||!root||root.closest('[data-webbridge-ui]')||!safe(root)||root.querySelector('textarea,[contenteditable=true],input[type=text]'))continue;
     out.push({author,root,region:conversationRegion(h)});
   }
   if(snapshotMemo)snapshotMemo.headings=out;
   return out;
 }
 // Learn from the selected sample, not the name of the website or model.
 // Store only structural selectors and an accessible author label; never
 // the answer text. A learned pattern remains scoped to its transcript.
 function stableScope(e){
   if(!e||e===document.body||e===document.documentElement)return null;
   const candidates=[];
   for(const a of ["id","data-testid","data-test","aria-label","role"]){
     const v=e.getAttribute(a);
     if(v&&v.length<=120)candidates.push(a==="id"?"#"+esc(v):e.localName+attrSelector(a,v));
   }
   for(const c of [...e.classList].filter(x=>x.length<80))candidates.push(e.localName+"."+esc(c));
   for(const c of candidates){try{if(document.querySelectorAll(c).length===1&&document.querySelector(c)===e)return c}catch{}}
   return null;
 }
 function headingLabel(h){return (h.getAttribute("aria-label")||h.textContent||"").trim().replace(/\s+/g," ")}
 function accessibleHeading(h){return !!h?.matches('h1,h2,h3,h4,h5,h6,[role="heading"]')&&h.matches('.sr-only,.visually-hidden,.screen-reader-only,[aria-label]')}
 function learnResponsePattern(e){
   if(!e||!roleMatch(e,"response",true))return null;
   // Direct role markers survive different markup and rich answer formats.
   const marked=e.closest(assistantSelector);
   if(marked){
     const region=conversationRegion(marked)||marked.parentElement,scope=stableScope(region);
     const anchor=assistantSelector.split(",").find(x=>marked.matches(x));
     if(scope&&anchor)return {root:marked,pattern:{kind:"branch",scope,anchor}};
   }
   // The role label is learned from the selected sample; arbitrary agent
   // names and localized labels work without editing the extension.
   for(let p=e;p&&p!==document.body;p=p.parentElement){
     const h=p.previousElementSibling;
     if(!accessibleHeading(h))continue;
     const region=conversationRegion(h),scope=stableScope(region),label=headingLabel(h);
     if(!scope||!label||label.length>120||headingAuthor(h)==="user")continue;
     const anchor=h.localName==="div"?'[role="heading"]':h.localName;
     const peers=[...region.querySelectorAll(anchor)].filter(x=>x!==h&&accessibleHeading(x)&&x.nextElementSibling&&headingLabel(x)!==label);
     if(headingAuthor(h)!=="assistant"&&!peers.length)continue;
     return {root:p,pattern:{kind:"heading",scope,anchor,label}};
   }
   // With no semantic author marker, learn an observed distinct message
   // branch inside a uniquely identifiable repeated collection.
   // Do not infer identity from nth-of-type or identical user/assistant CSS.
   for(let p=e;p&&p!==document.body;p=p.parentElement){
     const parent=p.parentElement,scope=stableScope(parent);
     if(!scope||!p.matches('div,article,section,li')||!roleMatch(p,"response",true)||
        p.querySelector(userSelector+",textarea,[contenteditable=true],input[type=text]")||
        headingMessages().some(x=>x.author==="user"&&p.contains(x.root)))continue;
     const peers=[...parent.children].filter(x=>x!==p&&x.localName===p.localName&&visible(x)&&(x.innerText||"").trim()&&!x.querySelector("textarea,[contenteditable=true],input[type=text]"));
     if(!peers.length)continue;
     const keys=["data-testid","data-test","data-role","data-author-role","data-message-author-role"];
     const candidates=keys.flatMap(k=>{const v=p.getAttribute(k);return v&&v.length<120?[p.localName+attrSelector(k,v)]:[]});
     const classes=[...p.classList].filter(c=>c.length<80&&!/^(active|selected|hover|focus|loading|streaming|done|hidden)/i.test(c));
     for(const c of classes)candidates.push(p.localName+"."+esc(c));
     if(classes.length>1)candidates.push(p.localName+classes.slice(0,3).map(c=>"."+esc(c)).join(""));
     for(const anchor of candidates){
       if(!peers.some(x=>!x.matches(anchor)))continue;
       if(peers.some(x=>x.matches(anchor)&&(x.matches(userSelector)||x.querySelector(userSelector)||headingOwner(x)?.author==="user")))continue;
       // A conversation region or a directly identified list is needed;
       // avoid learning a generic formatting wrapper in a single answer.
       if(!conversationRegion(p)&&!parent.id&&!parent.hasAttribute("data-testid")&&!parent.hasAttribute("data-test"))continue;
       return {root:p,pattern:{kind:"branch",scope,anchor:":scope > "+anchor}};
     }
   }
   return null;
 }
 function learnedResponseMatches(pattern,prompt=""){
   if(!pattern||!["heading","branch"].includes(pattern.kind))return null;
   try{
     const scopes=[...document.querySelectorAll(pattern.scope)];
     if(scopes.length!==1)return {matches:[],selector:pattern.scope+" · "+pattern.anchor};
     const scope=scopes[0];
     let rows=[];
     if(pattern.kind==="heading"){
       for(const h of scope.querySelectorAll(pattern.anchor)){
         if(!accessibleHeading(h)||headingLabel(h)!==pattern.label||headingAuthor(h)==="user")continue;
         if(h.nextElementSibling)rows.push(h.nextElementSibling);
       }
     }else rows=[...scope.querySelectorAll(pattern.anchor)];
     const norm=t=>String(t||"").normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
     const sent=norm(prompt);
     const users=headingMessages().filter(x=>x.author==="user");
     rows=rows.filter(e=>roleMatch(e,"response",true)&&!e.closest(reasoningUI)&&!e.querySelector(userSelector+",textarea,[contenteditable=true],input[type=text]")&&
       !users.some(x=>x.root===e||e.contains(x.root))&&(!sent||norm(e.innerText).indexOf(sent)===-1));
     rows=[...new Set(rows)].filter(e=>!rows.some(x=>x!==e&&x.contains(e)));
     return {matches:rows,selector:pattern.scope+" · "+pattern.anchor};
   }catch{return {matches:[],selector:"Learned response pattern"}}
 }
 function responseCaptureTarget(e,learn=true){
   const marked=e.closest(assistantSelector);
   if(marked&&roleMatch(marked,"response"))return marked;
   const owner=headingOwner(e);
   if(owner?.author==="assistant"&&roleMatch(owner.root,"response"))return owner.root;
   const learned=learn?learnResponsePattern(e):null;if(learned)return learned.root;
   const content=e.closest('.markdown,.prose');
   if(content&&roleMatch(content,"response"))return content;
   const fragment=e.closest(answerBlocks);
   const p=fragment?.parentElement;
   // For unmarked sites, choose only the immediate text container, not the
   // conversation list. Manual capture still allows exact selection.
   if(p&&p.matches('div,article,section')&&roleMatch(p,"response")&&
      !p.querySelector('button,[role=button],textarea,[contenteditable=true]')&&
      [...p.children].every(x=>x.matches(answerBlocks))&&(p.children.length===1||!!p.querySelector("pre,ul,ol,table,blockquote,h1,h2,h3,h4,h5,h6")))return p;
   return e;
 }
 function sameBranchShape(a,b){
   if(!a||!b||a.localName!==b.localName)return false;
   const fixed=e=>[...e.classList].filter(x=>x.length<80&&!/^(active|selected|hover|focus|loading|streaming|done|hidden)/i.test(x)).sort().join(" ");
   if(fixed(a)!==fixed(b))return false;
   for(const k of ["role","data-role","data-message-author-role","data-author-role"]){
     if(a.getAttribute(k)!==b.getAttribute(k))return false;
   }
   return true;
 }
 function responsePathParts(selector){
   const parts=selector.split(" > ");
   if(parts[0]!=="body"||parts.length<3||parts.length>70||
      !parts.slice(1).every(x=>/^[a-z][a-z0-9-]*:nth-of-type\([1-9]\d{0,3}\)$/i.test(x)))return null;
   return parts;
 }
 function repeatPath(parts,i){return parts.map((p,j)=>j===i?p.replace(/:nth-of-type\(\d+\)$/,""):p).join(" > ")}
 function pathBranch(e,depth){let p=e;while(p&&depth-->0)p=p.parentElement;return p}
 function repeatingResponsePath(selector,target=null){
   const parts=responsePathParts(selector);if(!parts)return null;
   const valid=e=>roleMatch(e,"response",true)&&!e.closest(userSelector)&&!e.querySelector(userSelector);
   let seed=target;
   if(!seed){try{seed=document.querySelector(selector)}catch{}}
   if(seed&&!valid(seed))seed=null;
   // When the captured answer is present, require a matching sibling branch
   // with the same structural shape. Generalize exactly one ancestor index.
   const indices=parts.slice(1).map((p,j)=>({i:j+1,n:Number(p.match(/:nth-of-type\((\d+)\)/)[1])})).sort((a,b)=>b.n-a.n);
   const best=indices[0];
   const dominant=parts.length>=10&&best.n>=3&&best.n>(indices[1]?.n||0)&&parts.length-1-best.i>=4;
   if(dominant)return repeatPath(parts,best.i);
   if(seed){
     for(let i=parts.length-3;i>=2;i--){
       const depth=parts.length-1-i,branch=pathBranch(seed,depth);
       if(!branch?.parentElement)continue;
       const candidate=repeatPath(parts,i);
       let peers=[];try{peers=[...document.querySelectorAll(candidate)].filter(e=>valid(e)&&e!==seed&&sameBranchShape(seed,e)&&sameBranchShape(branch,pathBranch(e,depth)))}catch{}
       if(peers.length&&peers.length<100)return candidate;
     }
   }
   // A first-answer capture may have no previous assistant turn to compare.
   // Use a real stable ancestor attribute/class within the recorded parent,
   // when the sibling structure distinguishes this branch from another turn.
   if(target&&seed){
     for(let i=parts.length-3;i>=2;i--){
       const depth=parts.length-1-i,branch=pathBranch(seed,depth);
       if(!branch?.parentElement)continue;
       const peers=[...branch.parentElement.children].filter(e=>e!==branch&&e.localName===branch.localName&&visible(e)&&
         !e.querySelector('textarea,[contenteditable=true],input[type=text]')&&(e.innerText||"").trim());
       if(!peers.length||peers.every(e=>sameBranchShape(branch,e)))continue;
       const anchors=[];
       for(const key of ["data-testid","data-test","data-role","data-author-role","data-message-author-role"]){
         const value=branch.getAttribute(key);if(value&&value.length<150)anchors.push(branch.localName+attrSelector(key,value));
       }
       const classes=[...branch.classList].filter(x=>x.length<80&&!/^(active|selected|hover|focus|loading|streaming|done|hidden)/i.test(x)).slice(0,3);
       if(classes.length)anchors.push(branch.localName+classes.map(c=>"."+esc(c)).join(""));
       for(const anchor of anchors){
         const candidate=parts.map((p,j)=>j===i?anchor:p).join(" > ");
         if(candidate.length>1000)continue;
         try{
           const found=[...document.querySelectorAll(candidate)];
           if(found.includes(seed)&&found.length<=100&&found.every(valid))return candidate;
         }catch{}
       }
     }
   }
   return null;
 }
 // A recorded response paragraph is a sample of the answer, not the
 // whole answer. A repeated turn path proves which immediate content
 // container belongs to each assistant turn, including code-only turns.
 // A code renderer may replace the paragraph AND its immediate wrapper.
 // Recover protocol blocks only inside the recorded response branch, not by
 // searching the whole document for arbitrary JSON (the user prompt also
 // contains JSON examples). Ordinary prose keeps its existing mapping.
 // The stored flexible segment is the message branch, not the content
 // wrapper. Renderers may change every descendant of that branch.
 let protocolPayloads=new WeakMap(),responseDiagnostics={branches:0,code_candidates:0,protocol_blocks:0,prompt_echoes:0};
 function protocolPayload(e){
   const code=e.matches("pre")?e.querySelector("code")||e:e.matches("code")?e:e.querySelector("pre code,pre,code")||e;
   if(!visible(code))return null;
   let lang="";
   for(let p=code,n=0;p&&n<4;p=p.parentElement,n++){
     const v=[p.getAttribute("data-language"),p.getAttribute("data-lang"),...[...p.classList].filter(x=>x.startsWith("language-")).map(x=>x.slice(9))].find(x=>x&&/^(?:json|wb-tool(?:-[a-zA-Z0-9_-]+)?)$/i.test(x));
     if(v){lang=v;break}
   }
   const source=code.textContent||"",raw=source.trim(),display=(code.innerText||"").trim();
   if(!raw||source.length>500000)return null;
   if(/^wb-tool(?:-[a-zA-Z0-9_-]+)?$/.test(lang))return {node:code.closest("pre")||code,lang,raw:source.replace(/\n$/,"")};
   for(const value of [...new Set([raw,display])]){
     try{
       const o=JSON.parse(value);
       if(o&&typeof o==="object"&&!Array.isArray(o)&&
          (Object.hasOwn(o,"content")||Object.hasOwn(o,"tool_calls")||Object.hasOwn(o,"refusal")||Object.hasOwn(o,"context_request")||Array.isArray(o.choices)))
         return {node:code.closest("pre")||code,lang:"json",raw:value};
     }catch{}
   }
   // Explicit code renderer plus protocol prefix: let the backend validate or
   // repair malformed JSON, rather than waiting forever for a perfect parse.
   if((lang==="json"||code.matches("pre,code"))&&/^\{\s*"(?:content|tool_calls|refusal|context_request|choices)"\s*:/.test(raw))
     return {node:code.closest("pre")||code,lang:"json",raw};
   return null;
 }
 function scopedProtocolBlocks(path,original,group,mapped,prompt=""){
   const parts=path.split(" > ");
   if(parts[0]!=="body"||parts.length<8||!["p","div","span","pre","code"].includes(group.tag))return [];
   const flex=parts.slice(1).map((part,i)=>({part,i:i+1})).filter(x=>!/^[a-z][a-z0-9-]*:nth-of-type\([1-9]\d{0,3}\)$/i.test(x.part));
   if(flex.length!==1||flex[0].i>=parts.length-4)return [];
   let branches=[];try{branches=[...document.querySelectorAll(parts.slice(0,flex[0].i+1).join(" > "))]}catch{return []}
   const normalizedText=x=>String(x||"").normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const sent=normalizedText(prompt);
   const blocks=[];
   // Restrict inspection to actual repeated turn branches. Never inspect a
   // general page root or composer. Exact prompt text excludes unmarked user
   // turns even on sites that expose no author attributes.
   for(const scope of branches.slice(-100)){
     if(!visible(scope)||scope.closest(userSelector+","+reasoningUI)||scope.querySelector(userSelector+",textarea,[contenteditable=true],input[type=text],form,[role=log]"))continue;
     responseDiagnostics.branches++;
     if(mapped.some(x=>scope.contains(x)))continue;
     const branchText=normalizedText(scope.innerText||scope.textContent);
     if(sent&&branchText.includes(sent)){responseDiagnostics.prompt_echoes++;continue}
     const author=!!scope.closest(assistantSelector)||!!scope.querySelector(assistantSelector);
     let nodes=[...scope.querySelectorAll('pre,code,[data-language],[data-lang],[role=code],[class*="language-"]')].filter(e=>visible(e)&&!e.closest(reasoningUI+","+userSelector+",[data-webbridge-ui]"));
     if(scope.matches('pre,code,[data-language],[data-lang],[role=code]'))nodes.unshift(scope);
     let found=[];
     const examine=nodes=>{
       for(const e of nodes.slice(-400)){
         responseDiagnostics.code_candidates++;
         const payload=protocolPayload(e);if(!payload)continue;
         if(!author&&sent&&sent.includes(normalizedText(payload.raw))){responseDiagnostics.prompt_echoes++;continue}
         if(!found.some(x=>x.node===payload.node||x.raw===payload.raw&&x.node.contains(payload.node)))found.push(payload);
       }
     };
     examine(nodes);
     // Some code components use div/span token nodes without pre/code tags.
     // Only consider a complete protocol-shaped payload inside this branch.
     if(!found.length){
       nodes=[...scope.querySelectorAll("div,span")].filter(e=>visible(e)&&!e.closest(reasoningUI+","+userSelector+",[data-webbridge-ui],"+control)&&
         /^\s*\{\s*"(?:content|tool_calls|refusal|context_request|choices)"\s*:/.test(e.textContent||""));
       examine(nodes.reverse());
     }
     const unique=found.filter(x=>!found.some(y=>y!==x&&y.node!==x.node&&x.node.contains(y.node)&&x.raw===y.raw));
     // Multiple distinct protocol objects in one unmarked message are
     // ambiguous. Do not select one arbitrarily or execute its contents.
     if(new Set(unique.map(x=>x.lang+"\n"+x.raw)).size!==1)continue;
     const payload=unique[0];if(!payload)continue;
     protocolPayloads.set(payload.node,payload);
     if(!blocks.includes(payload.node))blocks.push(payload.node);
   }
   responseDiagnostics.protocol_blocks+=blocks.length;
   return blocks;
 }
 function scopedAnswerContainers(path,original,group){
   if(!["p","span","li","code","pre","h1","h2","h3","h4","h5","h6"].includes(group.tag))return [];
   const parts=path.split(" > ");
   if(parts[0]!=="body"||parts.length<5||!new RegExp("^"+group.tag+":nth-of-type\\([1-9]\\d*\\)$","i").test(parts.at(-1)))return [];
   const flexible=parts.slice(1).map((part,i)=>({part,i:i+1})).filter(x=>!/^[a-z][a-z0-9-]*:nth-of-type\([1-9]\d{0,3}\)$/i.test(x.part));
   if(flexible.length!==1||flexible[0].i>=parts.length-3||!parts.at(-2).startsWith("div:")&&!/^(article|section):/.test(parts.at(-2)))return [];
   let seed=null;try{seed=document.querySelector(original)}catch{}
   if(seed&&!roleMatch(seed,"response",true))seed=null;
   // Prefer an actual matching sample for the branch identity. Never promote
   // the entire message list or mix user and assistant author markers.
   if(!seed){
     try{seed=[...document.querySelectorAll(path)].find(e=>roleMatch(e,"response",true)&&
       (group.selectors||[]).some(s=>!s.startsWith("body > ")&&e.matches(s)))||null}catch{}
   }
   const distance=parts.length-1-flexible[0].i;
   const seedBranch=seed&&pathBranch(seed,distance);
   try{
     const rows=[...document.querySelectorAll(parts.slice(0,-1).join(" > "))].filter(e=>{
       if(!roleMatch(e,"response",true)||e.closest(userSelector)||e.querySelector(userSelector)||
          e.closest(reasoningUI)||e.querySelector('input,textarea,[contenteditable=true],form,[role=log]'))return false;
       if([...e.querySelectorAll(assistantSelector)].length>1)return false;
       const branch=pathBranch(e,distance-1);
       if(seedBranch&&!sameBranchShape(seedBranch,branch))return false;
       // The recorded leaf or a rich text block must be inside this exact
       // content path. Code fences, tables and lists can replace the paragraph.
       return !!e.querySelector(answerBlocks);
     });
     return rows.length<=100?rows:[];
   }catch{return []}
 }
 function responseGroupMatches(loc,group,index,prompt=""){
   const mapped=[];let chosen=null;
   const valid=e=>roleMatch(e,"response",!!group.custom_control)&&(!group.tag||e.localName===group.tag)&&
      (!group.expected_text||(e.innerText||e.textContent||"").trim().replace(/\s+/g," ")===group.expected_text);
   let exact=null;try{exact=resolve(loc,true,index)}catch{}
   // Strong author-marked mappings already identify all matching turns.
   // Preserve the established behavior of sites with semantic selectors.
   if(exact&&/\[(?:data-message-author-role|data-author-role|data-role)=(?:"assistant"|'assistant')\]|\[data-testid=(?:"assistant-message"|'assistant-message')\]/i.test(exact.selector)&&
      exact.matches.every(e=>e.closest(assistantSelector)))return {matches:exact.matches,selector:exact.selector};
   // A stable semantic/class locator and a repeated structural path may
   // identify different turns. Only combine the latter if it is anchored in
   // the exact recorded path; never search arbitrary document text.
   for(const selector of group.selectors||[]){
     const family=repeatingResponsePath(selector);
     if(!family){
       // A stored scoped family has one non-positional ancestor between
       // otherwise exact path segments. Its anchor was verified at capture.
       const parts=selector.split(" > ");
       const flexible=parts.slice(1).map((part,i)=>({part,i:i+1})).filter(x=>!/^[a-z][a-z0-9-]*:nth-of-type\([1-9]\d{0,3}\)$/i.test(x.part));
       if(parts[0]==="body"&&flexible.length===1&&flexible[0].i>=2&&flexible[0].i<=parts.length-3&&
          /^[a-z][a-z0-9-]*(?:$|\.|\[)/i.test(flexible[0].part)){
         try{const rows=[...document.querySelectorAll(selector)].filter(valid);if(rows.length&&rows.length<=100){mapped.push(...rows);chosen=chosen||selector}}catch{}
         const roots=scopedAnswerContainers(selector,selector,group);
         if(roots.length){mapped.push(...roots);chosen=chosen||selector}
         const blocks=scopedProtocolBlocks(selector,selector,group,mapped,prompt);
         if(blocks.length){mapped.push(...blocks);chosen=chosen||selector}
       }
       continue;
     }
     try{
       const seed=document.querySelector(selector);
       const depth=selector.split(" > ").findIndex((p,i)=>p!==family.split(" > ")[i]);
       const distance=selector.split(" > ").length-1-depth;
       const seedBranch=seed&&pathBranch(seed,distance);
       const rows=[...document.querySelectorAll(family)].filter(e=>valid(e)&&(!seed||sameBranchShape(seed,e)&&sameBranchShape(seedBranch,pathBranch(e,distance))));
       if(rows.length&&rows.length<=100){mapped.push(...rows);chosen=chosen||family}
       const roots=scopedAnswerContainers(family,selector,group);
       if(roots.length){mapped.push(...roots);chosen=chosen||family}
       const blocks=scopedProtocolBlocks(family,selector,group,mapped,prompt);
       if(blocks.length){mapped.push(...blocks);chosen=chosen||family}
     }catch{}
   }
   // Existing first-match logic remains the fallback for exact mappings.
   if(exact){mapped.push(...exact.matches);chosen=chosen||exact.selector}
   return {matches:[...new Set(mapped)],selector:chosen};
 }
 function responseMapping(loc,allowSemantic=true,only=null,prompt=""){
   protocolPayloads=new WeakMap();responseDiagnostics={branches:0,code_candidates:0,protocol_blocks:0,prompt_echoes:0,heading_assistants:0,heading_users:0};
   const mapped=[];let selector=null,index=0;
   const headings=allowSemantic?headingMessages():[];
   const authorRoots=headings.filter(x=>x.author==="assistant"&&roleMatch(x.root,"response")).map(x=>x.root);
   responseDiagnostics.heading_assistants=authorRoots.length;
   responseDiagnostics.heading_users=headings.filter(x=>x.author==="user").length;
   // For one identified conversation, accessible author roles outrank
   // positional selectors and renderer-specific leaf classes.
   const regions=[...new Set(headings.map(x=>x.region))];
   if(!loc?.response_pattern&&authorRoots.length&&regions.length===1&&(only===null||only===0)){
     return {matches:authorRoots,selector:"Accessible assistant heading",index:0,semanticCount:authorRoots.length};
   }
   if(loc)for(let i=0;i<1+(loc.hints||[]).length;i++){
     const g=i?loc.hints[i-1]:loc;
     if(only!==null&&i!==only)continue;
     if(context!=="any"&&g.phase&&g.phase!=="any"&&g.phase!==context&&!(prompt&&g.phase==="chat"))continue;
     const r=learnedResponseMatches(g.response_pattern,prompt)||responseGroupMatches(loc,g,i,prompt);if(r.matches.length){mapped.push(...r.matches);if(!selector){selector=r.selector;index=i}}
   }
   const semantic=[...document.querySelectorAll(assistantSelector)].filter(e=>roleMatch(e,"response"));
   if(allowSemantic){
     // A site-declared assistant root is better than a child paragraph.
     for(let i=0;i<mapped.length;i++){
       const e=mapped[i],root=e.closest(assistantSelector);
       if(root&&semantic.includes(root))mapped[i]=root;
       else {
         const block=e.closest('.markdown,.prose');
         if(block&&roleMatch(block,"response"))mapped[i]=block;
         else if(e.matches(answerBlocks)&&e.parentElement?.querySelector("pre,ul,ol,table,blockquote")){
           const container=responseCaptureTarget(e,false);if(container!==e&&roleMatch(container,"response"))mapped[i]=container;
         }
       }
     }
     if(only===null&&!loc?.response_pattern)mapped.push(...semantic);
   }
   const userRoots=headings.filter(x=>x.author==="user").map(x=>x.root);
   const eligible=mapped.filter(e=>!userRoots.some(u=>u===e||u.contains(e)||e.contains(u)));
   const matches=[...new Set(eligible)].filter(e=>!eligible.some(x=>x!==e&&x.contains(e))).sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
   return {matches,selector:selector||(semantic.length&&allowSemantic&&only===null?assistantSelector:null),index,semanticCount:semantic.length};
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
   if(manual||role!=='reasoning'){
     const full='body > '+path.join(' > ');
     // Never truncate CSS syntax. Prefer a short, uniquely verified ancestor path.
     if(full.length<=1000){
       if(role==="response"){const family=repeatingResponsePath(full,e);if(family)out.unshift(family)}
       out.push(full);
     }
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
   const learned=role==="response"&&!manual?learnResponsePattern(e):null;
   return {selectors:[...new Set(out)].filter(s=>{if(!s||s.length>1000)return false;try{return [...document.querySelectorAll(s)].includes(e)}catch{return false}}).slice(0,12),tag:e.localName,role,...(learned?{response_pattern:learned.pattern}:{}),...(actionRoles.includes(role)?{signature:elementSignature(e),custom_control:manual||!e.matches(nativeControl)}:manual?{custom_control:true}:{}),...((role==='private_indicator'||role==='action_option')&&e.innerText?.trim()?{expected_text:e.innerText.trim().replace(/\s+/g,' ').slice(0,300)}:{})};
 }
 function roleMatch(e,role,manual=false){
   if(!visible(e)||e.closest('[data-webbridge-ui]'))return false;
   if(role==="input")return e.matches('textarea,input[type=text],input:not([type]),input[type=search]')||(e.isContentEditable&&!e.parentElement?.isContentEditable);
   if(actionRoles.includes(role))return actionMatch(e,role,manual);
   if(role==="reasoning")return !e.matches("html,body,main,nav,header,footer")&&!e.closest('[data-role="user"],[data-message-author-role="user"]')&&!!(e.innerText||"").trim();
   if(role==="response")return headingOwner(e)?.author!=="user"&&(manual||!e.closest(control))&&!e.matches('html,body,main,nav,header,footer,[role=log]')&&!e.closest('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid*="user-message"]')&&!e.querySelector('textarea,[contenteditable=true],input[type=text]')&&!!(e.innerText||e.textContent||"").trim();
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
   if(loc.role==="response"){
     const prior=context;context="any";
     try{const r=responseMapping(loc,args?.session?.semantic_fallback!==false,only);if(r.matches.length){const g=r.index?loc.hints[r.index-1]:loc;result={...r,phase:g.phase||"any",currentPhase:prior,scopeMismatch:prior!=="any"&&g.phase&&g.phase!=="any"&&g.phase!==prior}}}finally{context=prior}
   }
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
     let selected=null,hovered=null,pinned=false,route=location.href,finished=false;
     const box=document.createElement('div'), label=document.createElement('div');
     box.dataset.webbridgeUi='capture';label.dataset.webbridgeUi='capture';
     box.style.cssText='all:initial;box-sizing:border-box;position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #53e6c6;background:#53e6c618;border-radius:4px;box-shadow:0 0 0 3px #10182850';
     label.style.cssText='all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;background:#111b2c;color:#fff;padding:12px 16px;font:13px system-ui;border:1px solid #53e6c6;border-radius:12px;box-shadow:0 8px 40px #0005;width:480px;max-width:calc(100vw - 24px);max-height:calc(100vh - 32px);overflow:auto;box-sizing:border-box';
     const hint=document.createElement('div');hint.style.cssText='font-weight:600;margin:0 0 8px';hint.textContent=tr("WebBridge · Select ")+roleLabel(role);
     const controls=document.createElement('div');controls.style.cssText='display:flex;flex-wrap:wrap;gap:6px;margin:8px 0';
     function button(text,primary=false){
       const b=document.createElement('button');b.type='button';b.textContent=tr(text);
       b.style.cssText='all:initial;box-sizing:border-box;cursor:pointer;padding:6px 9px;border-radius:6px;font:600 12px system-ui;border:1px solid #53667c;background:'+(primary?'#65e4c6;color:#102e28':'#25384b;color:white');
       controls.append(b);return b;
     }
     const parent=button("↑ Parent"),child=button("↓ Child"),lock=button("Lock selection"),accept=button("Select highlighted",true),abort=button("Cancel");
     const meta=document.createElement('div'),status=document.createElement('div'),selectorTitle=document.createElement('div'),css=document.createElement('pre'),previewTitle=document.createElement('div'),preview=document.createElement('div');
     meta.dir='ltr';meta.style.cssText='font:12px ui-monospace,monospace;overflow-wrap:anywhere;color:#c5d6e8;margin:8px 0';
     status.style.cssText='font:12px system-ui;margin:6px 0;overflow-wrap:anywhere';
     selectorTitle.textContent=tr("Saved selectors");
     css.dir='ltr';css.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:92px;overflow:auto;background:#0a1322;padding:8px;border-radius:6px;font:11px ui-monospace,monospace;margin:5px 0 10px;color:#c9e8e2';
     previewTitle.textContent=tr("Content preview");
     preview.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow:auto;background:#0a1322;padding:8px;border-radius:6px;font:12px system-ui;margin:5px 0;color:#e4edf7';preview.dir='auto';
     label.append(hint,controls,meta,status,selectorTitle,css,previewTitle,preview);movableOverlay(label);
     label.dir=uiLang==="fa"?"rtl":"ltr";document.documentElement.append(box,label);
     const pick=e=>manual&&role!=="input"?(e instanceof HTMLElement?e:e.closest("svg")?.parentElement||e):actionRoles.includes(role)?pickAction(e):role==="input"?(e.closest('textarea,input,[contenteditable=true],[contenteditable=plaintext-only]')||e):role==="response"?responseCaptureTarget(e):e;
     function available(e){return !!e&&e instanceof Element&&e.isConnected&&roleMatch(e,role,manual)}
     function nextChild(){
       if(!selected)return null;
       // Walk back toward the exact hovered descendant, even when automatic
       // capture initially chose an ancestor.
       if(hovered&&selected!==hovered&&selected.contains(hovered)){
         let p=hovered;while(p.parentElement&&p.parentElement!==selected)p=p.parentElement;
         return p.parentElement===selected?p:null;
       }
       return [...selected.children].find(e=>visible(e)&&safe(e)&&!e.closest('[data-webbridge-ui]'))||null;
     }
     function disabled(b,value){b.disabled=value;b.style.opacity=value?'.45':'1';b.style.cursor=value?'not-allowed':'pointer'}
     function updateBox(){
       if(!selected?.isConnected){box.style.opacity='0';return}
       const r=selected.getBoundingClientRect();
       box.style.opacity=visible(selected)?'1':'0';
       Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',borderColor:available(selected)?'#53e6c6':'#f6ad55'});
     }
     function draw(e){
       selected=e;updateBox();
       const valid=available(e);
       const result=valid?selectors(e,role,manual):null;
       disabled(accept,!result?.selectors.length);
       disabled(parent,!e?.parentElement||e===document.body||e===document.documentElement);
       disabled(child,!nextChild());disabled(lock,!e);
       lock.textContent=tr(pinned?"Follow mouse":"Lock selection");
       hint.textContent=tr("WebBridge · Select ")+roleLabel(role)+(pinned?" · "+tr("Selection locked"):"");
       if(!e){meta.textContent="";status.textContent=tr("Hover a compatible element first");css.textContent="";preview.textContent="";return}
       const r=e.getBoundingClientRect();
       meta.textContent='<'+e.localName+'>'+' · '+Math.round(r.width)+' × '+Math.round(r.height)+' px · '+e.children.length+' '+tr("children");
       status.style.color=valid?'#a7f3d0':'#f6ad55';
       status.textContent=valid?(result?.selectors.length?tr("Compatible element"):tr("No reusable selector. Choose a stable control.")):tr("Not compatible with this capture role");
       if(role==="response"){
         if(result?.response_pattern){const pattern=result.response_pattern,matches=learnedResponseMatches(pattern)?.matches.length||0;
           status.textContent+=" · "+tr(pattern.kind==="heading"?"Learned author boundary":"Learned message boundary")+" · "+matches+" "+tr("matches");
         }else if(!manual)status.textContent+=" · "+tr("No reusable message boundary verified; sample selector only");
         else if(["p","span","code","li","strong","em"].includes(e.localName))status.textContent+=" · "+tr("Text fragment: select a parent for the whole answer.");
       }
       css.textContent=result?.selectors.map(s=>{
         let count=0;try{count=[...document.querySelectorAll(s)].filter(x=>available(x)&&x.localName===result.tag).length}catch{}
         return s+"  ["+count+" "+tr("matches")+"]";
       }).join("\n")||tr("No saved selector");
       if(result?.response_pattern){const p=result.response_pattern;css.textContent=tr("Learned pattern")+": "+p.scope+" → "+p.anchor+(p.label?" ["+p.label+"]":"")+"\n\n"+css.textContent}
       // Never read input values or sensitive descendants into a UI preview.
       let content="";
       if(valid&&safe(e)&&!e.querySelector('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete*=cc-]')){
         if(role==="input")content=e.getAttribute("aria-label")||e.getAttribute("placeholder")||tr("Input contents hidden");
         else if(role==="response")content=responseText(e);
         else content=(e.innerText||e.getAttribute("aria-label")||e.getAttribute("title")||"").trim();
       }
       preview.textContent=content?content.slice(0,1200)+(content.length>1200?"…":""):tr("No text preview");
     }
     function move(e){if(pinned||!(e.target instanceof Element)||e.target.closest('[data-webbridge-ui]'))return;if(e.target!==hovered){hovered=e.target;draw(pick(hovered))}}
     function navigate(up){
       if(!selected)return;
       const next=up?selected.parentElement:nextChild();
       if(!next||next===document.documentElement)return;
       pinned=true;draw(next);
     }
     function cleanup(){if(finished)return;finished=true;clearTimeout(timer);clearInterval(watch);box.remove();label.remove();window.removeEventListener('pointermove',move,true);window.removeEventListener('click',click,true);window.removeEventListener('keydown',key,true);window.removeEventListener('pagehide',leave);cancel=null}
     function fail(msg){cleanup();reject(Error(msg))}
     function leave(){fail('Page changed. Capture again on the current page.')}
     function choose(target){
       if(!available(target)){status.textContent=tr("Hover a compatible element first");return}
       const result=selectors(target,role,manual);
       if(role==="condition"){const text=(target.innerText||"").trim().replace(/\s+/g," ");if(text.length>=8&&text.length<=300)result.indicator_text=text}
       if(!result.selectors.length){status.textContent=tr("No reusable selector. Choose a stable control.");return}
       cleanup();resolve(result);
     }
     function click(e){
       const t=e.target;if(!(t instanceof Element))return;
       const b=t.closest('button');
       if([abort,accept,parent,child,lock].includes(b)){
         e.preventDefault();e.stopImmediatePropagation();
         if(b.disabled)return;
         if(b===abort)fail('Capture cancelled');else if(b===accept)choose(selected);else if(b===lock){pinned=!pinned;draw(selected)}else navigate(b===parent);
         return;
       }
       if(t.closest('[data-webbridge-ui]'))return;
       e.preventDefault();e.stopImmediatePropagation();
       if(pinned){if(selected?.contains(t))choose(selected);else status.textContent=tr("Selection locked; use Select highlighted or Follow mouse.");return}
       choose(hovered===t&&selected?selected:pick(t));
     }
     function key(e){
       if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();fail('Capture cancelled');return}
       if(e.target instanceof Element&&label.contains(e.target)&&e.target!==parent&&e.target!==child)return;
       if(selected&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();e.stopImmediatePropagation();navigate(e.key==='ArrowUp')}
       else if(e.key==='Enter'&&selected&&!(e.target instanceof Element&&label.contains(e.target))){e.preventDefault();e.stopImmediatePropagation();choose(selected)}
     }
     const timer=setTimeout(()=>fail('Capture timed out'),45000);
     const watch=setInterval(()=>{if(location.href!==route||!box.isConnected)leave();else updateBox()},100);
     cancel=()=>fail('Capture cancelled');draw(null);
     window.addEventListener('pointermove',move,true);window.addEventListener('click',click,true);window.addEventListener('keydown',key,true);window.addEventListener('pagehide',leave,{once:true});
   });
 }
 // Exclude explicitly marked reasoning/status UI, not arbitrary prose containing the word "thinking".
 const reasoningUI='details.reasoning,details.thinking,.reasoning-content,.thinking-content,.reasoning-text,.thinking-text,.reasoning-panel,.thinking-panel,.reasoning-block,.thinking-block,.thinking-indicator,.reasoning-indicator,[data-role="reasoning"],[data-role="thinking"],[data-message-author-role="reasoning"],[data-testid="thinking-indicator"],[data-testid="reasoning-indicator"],[data-testid="thinking-status"],[data-testid="reasoning-status"],[data-testid="thinking-content"],[data-testid="reasoning-content"],[data-testid="reasoning-panel"],[role="status"],[role="progressbar"]';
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
       let lang=[...(code?.classList||[])].find(x=>/^language-[a-zA-Z0-9_+#.-]{1,80}$/.test(x))?.slice(9)||
         [code?.getAttribute("data-language"),code?.getAttribute("data-lang"),n.getAttribute("data-language"),n.getAttribute("data-lang")].find(x=>x&&/^[a-zA-Z0-9_+#.-]{1,80}$/.test(x))||"";
       if(!lang){try{const value=JSON.parse(text);if(value&&typeof value==="object"&&!Array.isArray(value)&&(Object.hasOwn(value,"content")||Object.hasOwn(value,"tool_calls")||Object.hasOwn(value,"refusal")))lang="json"}catch{}}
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
 function codeToolbar(pre,root){
   for(let p=pre;p&&p!==root&&root.contains(p);p=p.parentElement){
     let bar=p.previousElementSibling;
     while(bar?.matches('button,[role="button"],svg,[aria-hidden=true]'))bar=bar.previousElementSibling;
     if(!bar||!(bar.matches('header,[role="toolbar"],.select-none')||getComputedStyle(bar).userSelect==="none")||
        bar.querySelector('pre,code,p,ul,ol,table,blockquote')||!bar.contains(bar.firstChild))continue;
     const copy=bar.cloneNode(true);
     copy.querySelectorAll('button,[role=button],svg,[aria-hidden=true]').forEach(x=>x.remove());
     const label=(copy.textContent||"").trim();
     if(!/^[a-zA-Z][a-zA-Z0-9_+#.-]{0,79}$/.test(label))continue;
     // Only a label directly adjacent to a code-only content wrapper,
     // not an arbitrary previous paragraph of the assistant answer.
     if(p.querySelectorAll('pre').length!==1||p.querySelector('p,ul,ol,table,blockquote'))continue;
     return {bar,lang:/^wb-tool(?:-|$)/.test(label)?label:label.toLowerCase()};
   }
   return null;
 }
 // A disclosure named Reasoning/Thinking is UI only when the label is
 // its summary, not a heading or word inside the answer's ordinary prose.
 function reasoningDisclosures(root){
   const label=/^(?:reasoning|thinking|thought process|chain of thought|تفکر|استدلال)(?:\s*[.…]+)?$/iu;
   return [...root.querySelectorAll("details")].filter(d=>{
     const h=[...d.children].find(x=>x.localName==="summary");
     return !!h&&label.test((h.innerText||h.textContent||"").trim());
   });
 }
 function responseExclusions(root){
   const excluded=new Set(reasoningDisclosures(root));
   // Author labels are separate from a sibling message-content element.
   // Preserve the same words when they occur inside real response prose.
   for(const e of root.querySelectorAll(".message-label,.author-label,.message-author,[data-role=author-label]")){
     if(e.closest("pre,code,blockquote,table")||e.children.length>2||(e.textContent||"").trim().length>120)continue;
     const siblings=[...e.parentElement.children];
     if(siblings.some(x=>x!==e&&x.matches(".message-text,.message-content,.answer-content,.response-content,[data-role=answer],[data-role=content],.markdown,.prose")))excluded.add(e);
   }
   return [...excluded];
 }
 function responseInfo(e,extra=[]){
   if(e.closest(reasoningUI)||extra.some(x=>x===e||x.contains(e)))return {text:"",pending:visible(e)};
   extra=[...extra,...responseExclusions(e)];
   const payload=protocolPayloads.get(e);
   if(payload){
     const f="`".repeat(Math.max(3,1+Math.max(0,...(payload.raw.match(/`+/g)||[]).map(x=>x.length))));
     return {text:f+payload.lang+"\n"+payload.raw+"\n"+f,pending:false};
   }
   const excluded='button,[role=button],script,style,svg,[hidden],[aria-hidden=true],[data-webbridge-ui],'+reasoningUI;
   const clone=e.cloneNode(true);
   const original=[...e.querySelectorAll("*")],copied=[...clone.querySelectorAll("*")],toolbars=new Set();
   for(const pre of e.querySelectorAll("pre")){
     const toolbar=codeToolbar(pre,e);
     if(!toolbar)continue;
     toolbars.add(toolbar.bar);
     const target=copied[original.indexOf(pre)];
     if(target&&!target.hasAttribute("data-language"))target.setAttribute("data-language",toolbar.lang);
   }
   for(let i=original.length-1;i>=0;i--)if(toolbars.has(original[i])||extra.includes(original[i])||original[i].matches(excluded)||isCitation(original[i])||getComputedStyle(original[i]).display==="none"||getComputedStyle(original[i]).visibility==="hidden")copied[i].remove();
   // Plain unstructured elements can carry original Markdown as text. Use the
   // structural converter only where there is meaningful HTML or excluded UI.
   const structured=clone.matches("pre,code")||clone.querySelector("p,div,ul,ol,li,strong,b,em,i,a,pre,code,h1,h2,h3,h4,h5,h6,blockquote,table,br,hr,del,s");
   const text=(clone.matches("code")&&/^(?:language-)?wb-tool(?:-|$)/.test([...clone.classList].find(c=>/^(?:language-)?wb-tool/.test(c))||"")?
     toMarkdown((()=>{const p=document.createElement("pre");p.append(clone);return p})()):structured?toMarkdown(clone):original.length===clone.querySelectorAll("*").length?(e.innerText||e.textContent||""):clone.textContent||"").trim();
   if(transientText(text))return {text:"",pending:true};
   return {text,pending:!text&&[...e.querySelectorAll(reasoningUI),...reasoningDisclosures(e)].some(visible)};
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
   const notify=records=>{
     if(liveWatch!==watch||watch.timer!==null)return;
     if(records.length&&records.every(r=>{
       const e=r.target.nodeType===Node.ELEMENT_NODE?r.target:r.target.parentElement;
       return !!e?.closest("[data-webbridge-ui]");
     }))return;
     // Coalesce bursts while still waking the worker promptly.
     watch.timer=setTimeout(()=>{
       watch.timer=null;
       if(liveWatch===watch)chrome.runtime.sendMessage({type:"agent_stream_changed",id:watch.id}).catch(()=>{});
     },80);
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
     // These author markers independently prove chat phase. Check them
     // before resolving the response mapping, which can scan the whole DOM.
     // Both paths return the same phase; mapped extraction is unchanged.
     const markers='[data-message-author-role="assistant"],[data-author-role="assistant"],[data-role="assistant"],[data-message-author-role="user"],[data-author-role="user"],[data-role="user"]';
     if([...document.querySelectorAll(markers)].some(e=>visible(e)&&!e.closest('[data-webbridge-ui]')))return 'chat';
     if(headingMessages().some(x=>visible(x.root)))return 'chat';
     try{if(responseMapping(args.elements?.response,args.session?.semantic_fallback!==false,null,args.prompt).matches.length)return 'chat'}catch{}
     const learned=args.elements?.response?.response_pattern;
     if(learned?.kind==="heading"){try{const scope=document.querySelector(learned.scope);if(scope&&[...scope.querySelectorAll(learned.anchor)].some(h=>accessibleHeading(h)&&h.nextElementSibling&&visible(h.nextElementSibling)))return 'chat'}catch{}}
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
 // Only an exact, visible alert outside the transcript can certify
 // rejection. An assistant quoting the error is not rejection evidence.
 const lengthErrorText="The message you submitted was too long, please edit it and resubmit.";
 const lengthAlertSelector='[role="alert"],[aria-live="assertive"],[data-testid*="toast" i]';
 let lengthWatch=null;
 const lengthAlerts=()=>[...document.querySelectorAll(lengthAlertSelector)].filter(e=>visible(e)&&!e.closest(userSelector+","+assistantSelector+',[data-webbridge-ui]')&&!headingOwner(e)&&String(e.innerText||"").replace(/\s+/g," ").trim()===lengthErrorText);
 function lengthRejection(){return lengthAlerts().length>0}
 // Arm immediately before the verified click. A static old alert, a
 // pre-click mutation or a replacement of an old identical alert alone
 // is NOT a fresh rejection. Require a fresh visible alert after absence
 // or an actual rewrite of the message inside the same observed alert.
 function armLengthWatch(){
   lengthWatch?.observer.disconnect();
   const initial=lengthAlerts(),w={id:crypto.randomUUID(),doc:docId,initial:new Set(initial),absent:!initial.length,fresh:false,observer:null};
   const observe=records=>{
     if(lengthWatch!==w)return;
     // Ignore unrelated streaming and UI mutations. Observe only alerts,
     // their descendants or ancestor visibility/attachment changes.
     const relevant=records.some(r=>{
       const e=r.target.nodeType===Node.ELEMENT_NODE?r.target:r.target.parentElement;
       if(e?.closest(lengthAlertSelector))return true;
       if(r.type==="attributes")return !!e?.querySelector(lengthAlertSelector);
       if(r.type!=="childList")return false;
       return [...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===Node.ELEMENT_NODE&&(n.matches(lengthAlertSelector)||n.querySelector(lengthAlertSelector)));
     });
     if(!relevant)return;
     const alerts=lengthAlerts();
     if(!alerts.length){w.absent=true;return}
     if(w.absent){w.fresh=true;w.observer.disconnect();return}
     for(const e of alerts){
       if(!w.initial.has(e))continue;
       if(records.some(r=>{
         if(r.target!==e&&!e.contains(r.target))return false;
         if(r.type==="characterData")return r.oldValue!==null&&r.oldValue!==r.target.data;
         if(r.type!=="childList")return false;
         // An explicit text replacement is stronger than a CSS/remount
         // event. Do not treat unrelated children/icons as new evidence.
         return [...r.addedNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim()===lengthErrorText)&&[...r.removedNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim()===lengthErrorText);
       })){w.fresh=true;w.observer.disconnect();break}
     }
   };
   w.observer=new MutationObserver(observe);
   lengthWatch=w;w.observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,characterDataOldValue:true,attributes:true,attributeFilter:["hidden","aria-hidden","class","style","role","aria-live"]});
   setTimeout(()=>{if(lengthWatch===w){w.observer.disconnect();lengthWatch=null}},160000);
   return w.id;
 }
 function lengthEvidence(){
   const w=lengthWatch;
   if(!w)return null;
   return {id:w.id,doc:w.doc,fresh:w.fresh&&lengthRejection()};
 }
 // The worker calls this only in its disposable repair probe. Learn
 // from the exact unpredictable test response, not arbitrary page text.
 function repairResponseCandidate(args){
   const expected=args.validation_expected;
   if(!/^MODEL-[A-F0-9]{8}$/.test(expected||""))return null;
   const mapped=responseMapping(undefined,true,null,args.prompt);
   const roots=mapped.matches.filter(e=>safe(e)&&roleMatch(e,"response")&&responseText(e).trim()===expected);
   if(roots.length!==1)return null;
   const e=roots[0],learned=learnResponsePattern(e);
   if(!learned&&!e.matches(assistantSelector))return null;
   const loc=selectors(e,"response",false);
   if(!loc.selectors.length)return null;
   return {...loc,phase:"chat",detection:"strict",hints:[]};
 }
 // Read-only discovery for a disposable repair probe. Only native,
 // explicitly labelled send controls near a unique message composer.
 // No arbitrary click target or input supplied by the repair model.
 // The planner sees semantic categories, never field values or page prose.
 const domRepairLabels=new Map([
   ["close","dismiss"],["dismiss","dismiss"],["not now","dismiss"],["skip","dismiss"],["cancel","dismiss"],
   ["try again","retry"],["retry","retry"],["continue","continue"],["continue to chat","continue"],["back to chat","continue"],["open chat","continue"],
   ["بستن","dismiss"],["لغو","dismiss"],["فعلاً نه","dismiss"],["تلاش مجدد","retry"],["ادامه","continue"]
 ]);
 function domRepairAction(e,args){
   if(!safe(e)||!visible(e)||!e.matches('button,[role=button]')||e.disabled||e.getAttribute("aria-disabled")==="true"||e.closest('form,header,nav,footer,[data-webbridge-ui],'+userSelector+','+assistantSelector))return null;
   // No navigation, form submissions, chat controls or embedded links.
   if(e.matches('[type=submit],a,[href],[formaction],[form]')||e.querySelector('a,input,textarea,[contenteditable=true]'))return null;
   for(const role of ["input","send","stop"]){try{const target=find(args.elements?.[role]);if(target&&(target===e||target.contains(e)||e.contains(target)))return null}catch{}}
   const label=normalized(actionLabel(e)).toLowerCase(),kind=domRepairLabels.get(label);
   if(!kind)return null;
   const region=e.closest('[role=dialog],[role=alert],[aria-live=assertive]');
   // A bare "Continue" or "Cancel" elsewhere in a site is not proof of
   // harmless UI recovery. Avoid sensitive/transactional dialogs entirely.
   if(!region&&!["continue to chat","back to chat","open chat"].includes(label))return null;
   if(region&&(region.querySelector('form,input:not([type=hidden]),textarea,[contenteditable=true]')||/\b(?:payment|billing|purchase|checkout|subscribe|subscription|delete account|close account|logout|sign out|password|transfer|confirm order)\b|پرداخت|خرید|حذف حساب|لغو اشتراک|رمز عبور/iu.test(String(region.innerText||"").slice(0,2000))))return null;
   return {label,kind};
 }
 function domRepairSelector(e){
   // Stable unique IDs/test IDs only; no nth-child guesses, values, names,
   // free-form labels or arbitrary CSS from the planner.
   for(const [attr,value] of [["id",e.id],["data-testid",e.getAttribute("data-testid")],["data-test",e.getAttribute("data-test")]]){
     if(!value||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)||/[0-9a-f]{12,}/i.test(value))continue;
     const css=e.localName+'['+attr+'="'+value+'"]';
     const found=document.querySelectorAll(css);
     if(found.length===1&&found[0]===e)return css;
   }
   return null;
 }
 function domRepairEvidence(args){
   const nodes=[...document.querySelectorAll('button,[role=button],[role=dialog],[role=alert],[aria-live=assertive],form')];
   const out=[];
   for(const e of nodes){
     if(out.length>=24)break;
     if(!visible(e)||!safe(e)||e.closest('[data-webbridge-ui],'+userSelector+','+assistantSelector))continue;
     const selector=domRepairSelector(e);if(!selector)continue;
     const action=domRepairAction(e,args);
     const login=e.matches('form')&&!!e.querySelector('input[type=password],input[autocomplete=username],input[type=email]');
     const kind=login?"login_form":e.matches('[role=dialog]')?"dialog":e.matches('[role=alert],[aria-live=assertive]')?"alert":action?"control":null;
     if(kind)out.push({selector,tag:e.localName,kind,action:action?.kind||null,label:action?.label||null});
   }
   return out;
 }
 function repairStructure(args){
   const allowedLabels=/^(?:send|send message|stop|stop generating|new chat|new conversation|message|prompt|reasoning|thinking|low|medium|high|submit|ارسال|ارسال پیام|توقف|گفتگوی جدید|پیام|تفکر)$/i;
   const nodes=[...document.querySelectorAll('textarea,[contenteditable=true],[role=textbox],button,[role=button],[role=combobox],[role=option],[role=menuitemradio],[role=alert],[aria-live=assertive]')].filter(e=>visible(e)&&safe(e)&&!e.closest('[data-webbridge-ui],'+userSelector+','+assistantSelector)&&!e.closest('form:has(input[type=password]),form:has(input[autocomplete=one-time-code])')).slice(0,40);
   const shown=css=>[...document.querySelectorAll(css)].some(e=>visible(e)&&!e.closest('[data-webbridge-ui],'+userSelector+','+assistantSelector));
   const page_signals={password_field:shown('input[type=password],input[autocomplete=current-password]'),account_field:shown('input[type=email],input[autocomplete=username]'),one_time_code_field:shown('input[autocomplete=one-time-code]'),dialog:shown('[role=dialog]'),alert:shown('[role=alert],[aria-live=assertive]')};
   return {page_signals,dom_candidates:domRepairEvidence(args),phase:phaseFor(args),controls:nodes.map(e=>{
     const label=actionLabel(e),r=e.getBoundingClientRect();
     return {tag:e.localName,kind:e.matches('textarea,[contenteditable=true],[role=textbox]')?"composer":e.matches('[role=alert],[aria-live=assertive]')?"alert":e.matches('[role=combobox],[role=option],[role=menuitemradio]')?"option":"control",label:allowedLabels.test(label)?label:null,disabled:!!e.disabled||e.getAttribute("aria-disabled")==="true",width:Math.round(r.width),height:Math.round(r.height)};
   }),mapping:Object.fromEntries(Object.entries(health(args).elements||{}).map(([k,v])=>[k,v==="available"?"available":"unavailable"])),assistant_count:document.querySelectorAll(assistantSelector).length,user_count:document.querySelectorAll(userSelector).length,length_alert:lengthRejection()};
 }
 function repairComposerCandidate(args){
   const inputs=[...document.querySelectorAll('textarea,[contenteditable=true][role=textbox],[contenteditable=true][data-lexical-editor=true],.ProseMirror[contenteditable=true],.tiptap[contenteditable=true]')].filter(e=>roleMatch(e,"input")&&safe(e)&&!e.closest('header,nav,footer,[role=dialog],'+userSelector+','+assistantSelector)&&!e.disabled&&!e.readOnly&&!/search|login|password|email|username|verification|sign.?in/i.test([e.id,e.getAttribute("name"),e.getAttribute("aria-label"),e.getAttribute("placeholder"),e.getAttribute("autocomplete")].join(" ")));
   const unique=inputs.filter(e=>!inputs.some(x=>x!==e&&x.contains(e)));
   if(unique.length!==1)return null;
   const input=unique[0];
   const identity=[input.id,input.getAttribute("name"),input.getAttribute("aria-label"),input.getAttribute("placeholder"),input.getAttribute("data-testid")].filter(Boolean).join(" ");
   if(!/composer|message|prompt|chat|پیام|پرسش/i.test(identity)&&!input.matches('.ProseMirror[contenteditable=true],.tiptap[contenteditable=true],[contenteditable=true][data-lexical-editor=true]'))return null;
   let send=null;
   for(let p=input.parentElement,depth=0;p&&p!==document.body&&depth<6;p=p.parentElement,depth++){
     if(p.querySelector('input[type=password],input[type=email],input[autocomplete=one-time-code],input[autocomplete*=password]'))return null;
     if([...p.querySelectorAll('textarea,input:not([type=hidden]):not([type=submit]):not([type=button]),[contenteditable=true]')].some(e=>e!==input&&visible(e)&&!input.contains(e)))return null;
     const controls=[...p.querySelectorAll('button,[role=button],input[type=submit]')].filter(e=>safe(e)&&actionMatch(e,"send")&&sendIdentity(e)&&!stopIdentity(e)&&(/^(send|send message|submit message|ارسال|ارسال پیام|发送)$/i.test(actionLabel(e))||/^(composer-send|send-button|send-message)$/i.test(e.getAttribute("data-testid")||""))&&!e.closest(userSelector+","+assistantSelector));
     if(controls.length>1)return null;
     if(controls.length===1){send=controls[0];break}
   }
   if(!send)return null;
   const make=(e,role)=>{
     const loc=selectors(e,role,false);
     loc.selectors=loc.selectors.filter(sel=>!sel.startsWith("body >")&&!sel.includes(":nth-of-type")&&(()=>{try{const m=[...document.querySelectorAll(sel)].filter(x=>roleMatch(x,role));return m.length===1&&m[0]===e}catch{return false}})());
     return loc.selectors.length?{...loc,phase:"any",detection:"strict",hints:[]}:null;
   };
   const a=make(input,"input"),b=make(send,"send");
   return a&&b?{input:a,send:b}:null;
 }
 function submissionState(args){
   const snap=snapshot(args);
   const canonical=v=>normalizedComposer(v).normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const expected=canonical(args.prompt);
   let composer="missing";
   try{
     const input=find(args.elements.input),values=composerValues(input).map(canonical);
     composer=values.length?(values.includes(expected)?"unchanged":values.every(v=>!v)?"empty":"changed"):"unknown";
   }catch{}
   const users=[...document.querySelectorAll('[data-message-author-role="user"],[data-author-role="user"],[data-role="user"],[data-testid="user-message"]')].filter(e=>visible(e)&&!e.closest('[data-webbridge-ui]')&&!e.querySelector('textarea,[contenteditable=true]'));
   users.push(...headingMessages().filter(x=>x.author==="user"&&visible(x.root)).map(x=>x.root));
   const roots=[...new Set(users)].filter(e=>!users.some(x=>x!==e&&x.contains(e)));
   const matchingUsers=roots.filter(e=>canonical(e.innerText||e.textContent||"")===expected).length;
   return {doc:snap.doc,composer,matchingUsers,users:roots.length,lengthRejected:lengthRejection(),lengthEvidence:lengthEvidence(),generating:!!(snap.stop||snap.thinking),stop:!!snap.stop,responses:snap.responses.length};
 }
 // Exact normalized visible text, not arbitrary page-wide substring matching.
 function indicatorState(key){
   try{
     if(!key.startsWith("wb-text:"))return [...document.querySelectorAll(key)].some(e=>visible(e)&&!e.closest("[data-webbridge-ui]"));
     const norm=v=>String(v||"").normalize("NFC").replace(/[‘’]/g,"'").replace(/\s+/gu," ").trim().toLowerCase();
     const wanted=norm(JSON.parse(key.slice(8)));
     if(wanted.length<8||wanted.length>300)return null;
     const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
     let node,count=0;
     while((node=walker.nextNode())&&++count<=30000){
       const e=node.parentElement;
       if(!e||e.closest("script,style,textarea,input,[contenteditable=true],[data-webbridge-ui]"))continue;
       if(!norm(node.nodeValue)||!wanted.includes(norm(node.nodeValue)))continue;
       for(let p=e,depth=0;p&&depth<3&&p!==document.body;p=p.parentElement,depth++){
         if(p.closest("[data-webbridge-ui],[contenteditable=true]"))break;
         if(norm(p.textContent)===wanted&&visible(p)&&norm(p.innerText)===wanted)return true;
       }
     }
     return count>30000?null:false;
   }catch{return null}
 }
 // Link replies to an explicit author boundary, not the number of old rows.
 function turnProof(args,matches){
   if(!args.turn_token&&!args.context_check)return null;
   const headings=headingMessages(),pattern=args.elements?.response?.response_pattern;
   let scope=null;
   if(pattern){try{const scopes=document.querySelectorAll(pattern.scope);if(scopes.length===1)scope=scopes[0]}catch{}}
   if(!scope){
     const regions=[...new Set(headings.filter(x=>x.author==="assistant"&&matches.some(e=>x.root===e||x.root.contains(e))).map(x=>x.region).filter(Boolean))];
     if(regions.length>1)return null;
     if(regions.length===1)scope=regions[0];
   }
   if(!scope){
     const regions=[...new Set(matches.map(conversationRegion).filter(Boolean))];
     if(regions.length>1)return null;
     if(regions.length===1)scope=regions[0];
   }
   if(!scope&&matches.length){
     // An explicit semantic user/assistant transcript may have no labeled
     // region. Find only the common parent of the mapped assistant roots.
     let parent=matches[0].parentElement;
     while(parent&&parent!==document.body&&!matches.every(e=>parent.contains(e)))parent=parent.parentElement;
     if(parent&&parent!==document.body&&parent.querySelector(userSelector))scope=parent;
   }
   if(!scope)return null;
   let users=[...scope.querySelectorAll(userSelector),...headings.filter(x=>x.author==="user"&&scope.contains(x.root)).map(x=>x.root)];
   if(pattern)users.push(...scope.querySelectorAll('article.message-user,article[data-role="user"],[data-author-role="user"]'));
   users=[...new Set(users)].filter(e=>visible(e)&&safe(e)&&!e.closest('[data-webbridge-ui]')&&!e.querySelector('textarea,[contenteditable=true],input[type=text]'));
   users=users.filter(e=>!users.some(x=>x!==e&&x.contains(e))).sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
   const user=users.at(-1);if(!user)return null;
   const norm=x=>normalizedComposer(x).normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const sent=norm(args.prompt);
   const bodies=[...user.querySelectorAll(".message-text,.message-content,[data-message-content],[data-role=content],.whitespace-pre-wrap")];
   const outer=bodies.filter(e=>!bodies.some(x=>x!==e&&x.contains(e)));
   const content=outer.length===1?outer[0]:null;
   const copy=(content||user).cloneNode(true);
   copy.querySelectorAll('button,[role=button],svg,[aria-hidden=true],[hidden],[data-webbridge-ui]').forEach(x=>x.remove());
   const identity=e=>{if(!ids.has(e))ids.set(e,++seq);return ids.get(e)};
   const following=matches.filter(e=>!user.contains(e)&&!e.contains(user)&&(user.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING)).map(identity);
   return {user:identity(user),users:users.slice(-100).map(identity),latestText:norm(copy.textContent).slice(0,200001),match:!!sent&&[user.innerText,content?.innerText,copy.textContent].some(x=>norm(x)===sent),following};
 }
 function durableTurnProof(args,matches){
   if(!args.durable_recovery)return null;
   const headings=headingMessages();
   let users=[...document.querySelectorAll(userSelector),...headings.filter(x=>x.author==="user").map(x=>x.root)];
   users=[...new Set(users)].filter(e=>visible(e)&&safe(e)&&!e.closest('[data-webbridge-ui]')&&!e.querySelector('textarea,[contenteditable=true],input[type=text]'));
   users=users.filter(e=>!users.some(x=>x!==e&&x.contains(e))).sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
   const regions=[...new Set(users.map(conversationRegion).filter(Boolean))];
   if(regions.length>1||users.length>200||(!users.length&&matches.length))return null;
   const norm=x=>normalizedComposer(x).normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const texts=users.map(u=>{
     const bodies=[...u.querySelectorAll(".message-text,.message-content,[data-message-content],[data-role=content],.whitespace-pre-wrap")];
     const outer=bodies.filter(e=>!bodies.some(x=>x!==e&&x.contains(e)));
     const copy=(outer.length===1?outer[0]:u).cloneNode(true);
     copy.querySelectorAll('button,[role=button],svg,[aria-hidden=true],[hidden],[data-webbridge-ui]').forEach(x=>x.remove());
     return norm(copy.textContent);
   });
   if(texts.some(x=>!x||x.length>200001)||texts.reduce((n,x)=>n+x.length,0)>2000000)return null;
   const user=users.at(-1),sent=norm(args.prompt);
   // Prefer author-marked roots over a changed saved locator; no arbitrary
   // unmarked text is used after a reload.
   let roots=[...document.querySelectorAll(assistantSelector),...headings.filter(x=>x.author==="assistant").map(x=>x.root)];
   roots=[...new Set(roots)].filter(e=>roleMatch(e,"response")&&safe(e)&&(!regions.length||conversationRegion(e)===regions[0]));
   roots=roots.filter(e=>!roots.some(x=>x!==e&&x.contains(e)));
   if(!roots.length&&regions.length===1)roots=matches.filter(e=>roleMatch(e,"response")&&conversationRegion(e)===regions[0]);
   const following=user?roots.filter(e=>!user.contains(e)&&!e.contains(user)&&(user.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING)):[];
   // Multiple candidate responses are ambiguous, never select the last.
   return {texts,match:!!user&&!!sent&&texts.at(-1)===sent,answer:following.length===1?responseText(following[0]):null,following:following.length};
 }
 function snapshot(args){
   const prior=snapshotMemo;snapshotMemo={};
   try{return readSnapshot(args)}finally{snapshotMemo=prior}
 }
 function readSnapshot(args){
   context=phaseFor(args);
   const mapped=responseMapping(args.elements.response,args.session?.semantic_fallback!==false,null,args.prompt);
   const matches=mapped.matches;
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
   const reasoningNodes=[...new Set([...explicit,...matches.flatMap(e=>[...e.querySelectorAll(reasoningUI),...reasoningDisclosures(e)].filter(x=>!x.matches('[role="status"],[role="progressbar"],[data-testid$="-indicator"],[data-testid$="-status"]')))])]
     .filter(e=>visible(e)&&!e.closest('[data-role="user"],[data-message-author-role="user"],[data-webbridge-ui]'));
   const reasoningRows=reasoningNodes.filter(e=>!reasoningNodes.some(x=>x!==e&&x.contains(e))).map(e=>{
     if(!ids.has(e))ids.set(e,++seq);
     const text=(e.innerText||"").trim();
     return {id:ids.get(e),text:transientText(text)?"":text.slice(0,100000)}
   }).filter(x=>x.text);
   const observed=matches.slice(-100).map(e=>{if(!ids.has(e))ids.set(e,++seq);const info=responseInfo(e,explicit);return {id:ids.get(e),text:info.text.slice(0,500000),pending:info.pending}});
   const responses=observed.filter(x=>x.text).map(({id,text})=>({id,text}));
   const selectorStates=Object.create(null);
   for(const c of args.fallback?.fatal_indicators||[]){
     try{selectorStates[c.selector]=[...document.querySelectorAll(c.selector)].some(e=>visible(e)&&!e.closest("[data-webbridge-ui]"))}catch{selectorStates[c.selector]=null}
   }
   for(const rule of args.fallback?.rules||[])if(rule.enabled)for(const group of rule.groups||[])for(const c of group.conditions||[])if(["exists","missing"].includes(c.kind)&&c.selector&&!Object.hasOwn(selectorStates,c.selector)){
     try{selectorStates[c.selector]=[...document.querySelectorAll(c.selector)].some(e=>visible(e)&&!e.closest("[data-webbridge-ui]"))}catch{selectorStates[c.selector]=null}
   }
   for(const selector of (args.observation_selectors||[]).slice(0,256)){
     if(typeof selector!=="string"||Object.hasOwn(selectorStates,selector))continue;
     selectorStates[selector]=indicatorState(selector);
   }
   let complete=null;try{const e=find(args.elements.completion);if(!ids.has(e))ids.set(e,++seq);complete=String(ids.get(e))}catch{}
   const stop=stopControl(args);
   if(stop&&!ids.has(stop))ids.set(stop,++seq);
   return {doc:docId,phase:context,responses,lengthRejected:lengthRejection(),lengthEvidence:lengthEvidence(),turnProof:turnProof(args,matches),durableProof:durableTurnProof(args,matches),selectorStates,reasoning:reasoningRows.slice(-100),thinking:observed.at(-1)?.pending===true,assistantMarkers:mapped.semanticCount,responseCandidates:matches.length,responseDiagnostics:{...responseDiagnostics},stop:stop?String(ids.get(stop)):null,stopNamed:!!stop&&/(?:\bstop\b|توقف|قطع پاسخ)/iu.test([stop.getAttribute("data-testid"),stop.getAttribute("aria-label"),stop.getAttribute("title"),stop.innerText].filter(Boolean).join(" ")),complete,url:location.href};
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
   const candidates=[...document.querySelectorAll('button[data-testid="composer-stop"],button[aria-label="Stop" i],button[aria-label="Stop generating" i],button[aria-label="Stop generation" i],button[aria-label="Stop response" i],[role="button"][aria-label="Stop generating" i],button[aria-label="توقف تولید پاسخ"]')].filter(e=>active(e)&&named(e));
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
 const codeMirrorComposer=e=>e.isContentEditable&&e.matches(".cm-content")&&!!e.closest(".cm-editor");
 const cmBuffer=e=>!!e?.matches('img.cm-widgetBuffer[aria-hidden="true"]');
 const cmVirtualGap=e=>e.matches('div[contenteditable=false]')&&!e.className&&!e.childNodes.length&&e.attributes.length===2&&/^height:\s*[0-9.]+px;?$/.test(e.getAttribute("style")||"")&&cmBuffer(e.previousElementSibling)&&cmBuffer(e.nextElementSibling)&&e.parentElement?.matches(".cm-line");
 const composerDecoration=(input,e)=>codeMirrorComposer(input)&&(
   e.matches('span.cm-placeholder[contenteditable=false][aria-hidden="true"]')||cmBuffer(e)||cmVirtualGap(e)
 );
 function cmSelectAll(input){
   requireAutomation();input.focus();
   const mac=/Mac|iPhone|iPad/.test(navigator.platform||"");
   const event=new KeyboardEvent("keydown",{key:"a",code:"KeyA",ctrlKey:!mac,metaKey:mac,bubbles:true,cancelable:true});
   input.dispatchEvent(event);
   return event.defaultPrevented;
 }
 function cmFullText(input){
   // CodeMirror renders only the viewport for large documents. Its own
   // select-all/copy handlers expose the full logical document through an
   // in-memory DataTransfer. Never read or modify the system clipboard.
   try{
     if(!cmSelectAll(input))return null;
     const data=new DataTransfer();
     const event=new ClipboardEvent("copy",{clipboardData:data,bubbles:true,cancelable:true});
     input.dispatchEvent(event);
     return event.defaultPrevented&&data.types.includes("text/plain")?data.getData("text/plain"):null;
   }catch{return null}
 }
 function composerValues(input,allowSelection=true){
   if(!input.isContentEditable)return [input.value??""];
   const block=e=>e.nodeType===1&&/^(P|DIV|LI|PRE|BLOCKQUOTE|H[1-6])$/.test(e.tagName);
   function read(node){
     if(node.nodeType===3)return node.nodeValue||"";
     if(node.nodeType!==1)return "";
     if(composerDecoration(input,node))return "";
     if(node.matches("br"))return node.matches(".ProseMirror-trailingBreak")?"":"\n";
     if(node.matches("[contenteditable=false]"))return node.textContent||"";
     // An empty paragraph's sole BR is an editor placeholder, not content.
     const children=[...node.childNodes].filter(n=>n.nodeType!==1||!composerDecoration(input,n));
     if(children.length===1&&children[0].nodeName==="BR"&&(node===input||block(node)))return "";
     let out="",priorBlock=false,seen=false;
     for(const child of children){
       if(child.nodeType!==1&&child.nodeType!==3)continue;
       const isBlock=block(child),part=read(child);
       if(seen&&(isBlock||priorBlock))out+="\n";
       out+=part;priorBlock=isBlock;seen=true;
     }
     return out;
   }
   const structured=read(input);
   if(codeMirrorComposer(input)){
     // Even a single long wrapped line can be virtualized without a
     // named gap class. For nonempty documents require the editor's
     // own full-text copy, rather than trusting visible line fragments.
     if(structured===""&&!input.querySelector(".cm-gap,.cm-lineGap")&&![...input.querySelectorAll("div[contenteditable=false]")].some(cmVirtualGap)&&input.children.length<=1)return [""];
     if(!allowSelection)return structured!==""?[structured]:[];
     const full=cmFullText(input);
     return full===null?[]:[full];
   }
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
   if(codeMirrorComposer(input)){
     if(cmSelectAll(input))return;
     if(input.querySelector(".cm-gap,.cm-lineGap"))throw Error("Full editor selection unavailable; message not sent");
   }
   input.focus();
   const selection=window.getSelection(),range=document.createRange();
   range.selectNodeContents(input);selection.removeAllRanges();selection.addRange(range);
 }
 const richEditor=e=>codeMirrorComposer(e)||e.matches(".ProseMirror,.tiptap,[data-lexical-editor=true],[data-slate-editor=true]");
 function setNativeValue(input,value){
   input.focus();
   const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
   Object.getOwnPropertyDescriptor(proto,"value").set.call(input,value);
   input.dispatchEvent(new Event("input",{bubbles:true}));
   input.dispatchEvent(new Event("change",{bubbles:true}));
 }
 function emptyComposer(input){
   return composerMatches(input,"")&&![...input.querySelectorAll('[contenteditable=false],img,video,audio,iframe')].some(e=>!composerDecoration(input,e));
 }
 function idleComposerStatus(input){
   // A passive probe must never focus/select a rich composer or invoke clipboard handlers.
   const values=composerValues(input,false);
   if(!values.length)return "composer_not_ready";
   if(values.some(value=>normalizedComposer(value)!=="")||[...input.querySelectorAll('[contenteditable=false],img,video,audio,iframe')].some(e=>!composerDecoration(input,e)))return "draft_present";
   return "";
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
   requireAutomation();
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
   requireAutomation();input=find(args.elements.input);
   selectComposer(input);
   try{input.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,composed:true,inputType:"deleteContentBackward"}))}catch{}
   current=await waitForEmpty(args,input);
   if(current)return current;
   requireAutomation();input=find(args.elements.input);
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
    requireAutomation();
    const target=String(prompt).replace(/\r\n?/g,"\n");
    if(!input.isContentEditable){setNativeValue(input,target);return "native_value"}
    if(!input.isConnected||!safe(input))throw Error("Composer unavailable; message not sent");
    if(codeMirrorComposer(input)){
      // Preserve the framework-owned line DOM. Native editing lets its
      // DOM observer commit the change as a document transaction.
      selectComposer(input);
      if(!document.execCommand("insertText",false,target))throw Error("Editor rejected text insertion; message not sent");
      return "native_editor_insert";
    }
    replaceEditableDocument(input,target);
    return "document_replace";
  }
  async function composerDigest(text){
   if(!crypto.subtle)return null;
   const bytes=new TextEncoder().encode(normalizedComposer(text));
   return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
 }
 const composerHasUnexpectedEmbed=input=>codeMirrorComposer(input)&&[...input.querySelectorAll('[contenteditable=false],img,video,audio,iframe')].some(e=>!composerDecoration(input,e)&&!e.matches('.cm-gap,.cm-lineGap'));
 async function composerCheck(input,prompt,readValues=null){
   const expected=normalizedComposer(prompt);
   const values=readValues??composerValues(input).map(normalizedComposer);
   const actual=values.find(v=>v===expected)??values[0]??"";
   const canonical=v=>v.normalize("NFC").replace(/[\u200B\uFEFF]/g,"").replace(/\s+/gu," ").trim();
   const exact=actual===expected;
   const equivalent=exact||canonical(actual)===canonical(expected);
   let count=0,first=-1,samples=[];
   if(!exact)for(let i=0;i<Math.max(expected.length,actual.length);i++){
     if(expected[i]===actual[i])continue;
     count++;if(first<0)first=i;
     if(samples.length<8)samples.push([i,expected.charCodeAt(i)||null,actual.charCodeAt(i)||null]);
   }
   const cm=codeMirrorComposer(input);
   const embedded=composerHasUnexpectedEmbed(input);
   const allowed=cm?values.length>0&&exact&&!embedded:(exact|| (actual.trim().length>0 && (equivalent || (actual.length===expected.length && count<=Math.min(32,Math.max(1,Math.floor(expected.length*0.001)))))));
   const expected_hash=await composerDigest(expected);
   const detail={allowed,exact,equivalent,expected:expected.length,actual:actual.length,first_difference:first,differing_positions:count,samples,expected_hash,actual_hash:exact?expected_hash:await composerDigest(actual)};
   if(!exact)console.warn("WebBridge composer verification",detail);
   if(!allowed)throw Error("Composer verification failed; message not sent "+JSON.stringify(detail));
   return detail;
 }
 async function composerHashMatches(input,prompt){return (await composerCheck(input,prompt)).allowed}
 async function prepare(args){
   context=phaseFor(args);
   const started=performance.now();let input;
   try{input=find(args.elements.input)}catch{throw Error("Input not found before insertion")}
   const baseline=snapshot(args),snapshotMs=Math.round(performance.now()-started);
   if(baseline.stop||baseline.thinking)throw Error('Website is still generating. Wait or stop it before sending another message.');
   if(input.disabled||input.readOnly)throw Error('Input unavailable');
   const pasteStart=performance.now();
   const cleared=await clearComposer(args,input);
   requireAutomation();const insertMethod=await writeComposer(cleared,args.prompt,args);
   // Wait briefly for the editor framework to commit the transaction.
   // Do not click Send if the actual message differs, even after normalizing line breaks.
   // Give DOM observers and controlled editors time to accept or reject the
   // document. Re-read the mapped root; do not retry an insertion.
   // Verify immediately when the framework has committed; wait only on mismatch.
   let current,verification,lastError;
   const until=performance.now()+1200;
   do{
     context=phaseFor(args);
     try{current=find(args.elements.input);verification=await composerCheck(current,args.prompt);break}catch(e){lastError=e}
     await sleep(50);
   }while(performance.now()<until);
   if(!verification)throw lastError||Error("Composer unavailable; message not sent");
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
     requireAutomation();context=phaseFor(args);let e;
     try{e=sendTarget(args)}catch(err){lastError=err.message}
     if(e&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!isStopState(e,args)&&!e.closest('[inert]')&&getComputedStyle(e).pointerEvents!=='none'){
       // Resolve again immediately before clicking. A framework may have swapped
       // the icon/control after filling the composer. Never acknowledge a vanished target.
       let current;try{current=sendTarget(args)}catch(err){lastError=err.message;await sleep(100);continue}
       if(current!==e||!e.isConnected){await sleep(100);continue}
       const input=find(args.elements.input);
       const beforeValues=composerValues(input).map(normalizedComposer);
       const verification=await composerCheck(input,args.prompt,beforeValues);
       if(!input.isConnected||!e.isConnected||sendTarget(args)!==e||find(args.elements.input)!==input)throw Error("Composer or Send control changed during verification; message not sent");
       if(stopControl(args))throw Error("Website is still generating; message not sent");
       // Hashing is asynchronous. Recheck the exact target and composer after it.
       if(!input.isConnected||!e.isConnected||sendTarget(args)!==e||find(args.elements.input)!==input||e.disabled||e.getAttribute("aria-disabled")==="true"||isStopState(e,args)||stopControl(args)||composerHasUnexpectedEmbed(input)||JSON.stringify(composerValues(input).map(normalizedComposer))!==JSON.stringify(beforeValues))throw Error("Composer or Send control changed during verification; message not sent");
       requireAutomation();
       if(args.model_menu_verification&&!activationRepairProbe({...args,...args.model_menu_verification,activation_phase:"closed_proof"})?.closedProof)
         throw Error("Exact model changed or browser document was replaced; message not sent");
       const lengthWatchId=armLengthWatch();e.click();
       return {clicked:true,verification,lengthWatchId};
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
   if(args.dom_generated){
     const css=loc.selectors?.[0];
     if(!css||loc.selectors.length!==1)throw Error("Invalid generated target");
     const found=document.querySelectorAll(css);
     if(found.length!==1)throw Error("Generated target is missing or ambiguous");
     const e=found[0],action=domRepairAction(e,args);
     if(domRepairSelector(e)!==css||!action||action.label!==loc.expected_text||e.localName!==loc.tag)throw Error("Generated target semantics changed");
     return e;
   }

   // An opener's text may reflect its current selection. Relax text only for a
   // uniquely mapped, explicitly identifiable menu opener, not an actual option.
   if(args.reasoning_preset&&step.operation==="click"&&loc.expected_text){
     const semantic=loc.selectors.filter(s=>/^[a-z][a-z0-9-]*\[(?:aria-label|data-testid|data-test)="[^"]+"\]$/i.test(s));
     for(const selector of semantic){
       try{
         const matches=[...document.querySelectorAll(selector)].filter(e=>visible(e)&&safe(e)&&actionMatch(e,loc.role,!!loc.custom_control)&&
           (e.hasAttribute("aria-haspopup")||e.hasAttribute("aria-expanded")||e.hasAttribute("aria-controls"))&&
           !e.matches('[aria-checked],[aria-selected],[role=menuitemradio],[role=menuitemcheckbox],[role=option]'));
         if(matches.length===1&&(!loc.phase||loc.phase==="any"||loc.phase===context||context==="any"))return matches[0];
       }catch{}
     }
   }
   if(args.reasoning_preset&&step.operation==="click"){
     const stable=loc.selectors.filter(s=>/^[a-z][a-z0-9-]*\[(?:aria-label|data-testid|data-test)="[^"]+"\]$/i.test(s));
     for(const selector of stable){
       try{
         const candidates=[...document.querySelectorAll(selector)].filter(e=>safe(e)&&visible(e)&&actionMatch(e,loc.role,!!loc.custom_control));
         if(candidates.length!==1)continue;
         const e=candidates[0],opener=e.matches('button,[role=button]')&&
           (e.hasAttribute("aria-haspopup")||e.hasAttribute("aria-expanded")||e.hasAttribute("aria-controls"));
         if(opener&&!e.matches('[aria-checked],[aria-selected],[role=menuitemradio],[role=menuitemcheckbox],[role=option]'))return e;
       }catch{}
     }
   }
   if(args.reasoning_preset){
     const stable=loc.selectors.filter(s=>/^[a-z][a-z0-9-]*\[(?:aria-label|data-testid|data-test|title|name)="[^"]+"\]$/i.test(s));
     if(stable.length){try{return find({...loc,selectors:stable,hints:[]})}catch{}}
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

 // This binding is content-script-local and document-local. It can only be
 // established from the original, exact, executable option before clicking.
 // Row text can add a quota/status badge or replace its selection icon later.
 const activationOptionObservations=new Map();
 function optionTextAnchors(row){
   const out=[];
   for(const node of row.querySelectorAll("span,strong,b,[role=heading]")){
     if(node.childElementCount||node.closest('svg,[aria-hidden="true"],[role=status],[aria-live]:not([aria-live=off])')||!visible(node))continue;
     // Optional layout decorations are not model identity.
     if([...node.classList].some(c=>/(^|[-_])(?:badge|status|pill|quota)([-_]|$)/i.test(c)))continue;
     const value=normalized(node.innerText||node.textContent||"");
     if(!value||value.length>240)continue;
     const shape=[];
     for(let p=node;p&&p!==row;p=p.parentElement){
       if(shape.length>=6)return [];
       // Tag path, not nth-child. Independent labels/descriptions can sit in
       // different containers without depending on changing CSS state classes.
       shape.unshift(p.localName);
     }
     out.push({key:shape.join("/"),value});
   }
   return out.length<=16?out:[];
 }
 function optionRoster(scoped){
   const anchors=scoped.map(optionTextAnchors);
   // Readback may tolerate new, separate badge text, never mutable identity.
   // Require two distinct text roles (e.g. label and description), each
   // structurally located within its own row before the action.
   if(anchors.some(row=>row.length<2||new Set(row.map(x=>x.key)).size<2||new Set(row.map(x=>x.value)).size<2))return null;
   const roster=anchors.map(row=>({anchors:row,source:row.map(x=>x.value).join(" ")}));
   return new Set(roster.map(x=>x.source)).size===roster.length?roster:null;
 }
 function optionRosterMatches(scoped,roster){
   if(scoped.length!==roster.length)return false;
   const now=scoped.map(optionTextAnchors);
   const matches=(row,record)=>record.anchors.every(a=>row.filter(b=>a.key===b.key&&a.value===b.value).length===1);
   return roster.every((record,i)=>matches(now[i],record)&&now.filter(row=>matches(row,record)).length===1);
 }
 function modelTriggerAnchors(opener){
   const parts=optionTextAnchors(opener);
   const aria=normalized(opener.getAttribute("aria-label")||"");
   if(aria)parts.push({key:"aria-label",value:aria});
   if(!opener.childElementCount)parts.push({key:"button-text",value:normalized(opener.innerText||"")});
   return parts;
 }
 function activationRepairProbe(args){
   const steps=args.activation_steps;
   if(!Array.isArray(steps)||steps.length!==2||steps.some(s=>s.operation!=="click"))return null;
   const [first,option]=steps, recorded=option.target;
   const expected=normalized(recorded?.expected_text||"");
   if(!expected||first.target?.tag!=="button"||recorded.tag!=="button")return null;
   // Use only recorded option families. CSS positions, arbitrary page text,
   // unrelated menu controls and controls that submit a form are not candidates.
   const families=[...new Set((recorded.selectors||[]).flatMap(s=>{
     const m=/^button\.([a-z0-9-]+-option)(?:\.[a-z0-9-]+)*$/i.exec(s);
     if(!m||!/(^|-)model(?:-|$)/.test(m[1]))return [];
     return [m[1].slice(0,-7)];
   }))];
   if(families.length!==1)return null;
   const family=families[0], selector="button."+family+"-trigger[aria-expanded]";
   const matched=[...document.querySelectorAll(selector)];
   if(matched.length!==1)return null;
   const opener=matched[0];
   if(!(first.target.selectors||[]).some(s=>s===selector||/^button(?:\.[a-z0-9_-]+)+$/i.test(s)&&opener.matches(s)))return null;
   const allowed=e=>visible(e)&&safe(e)&&actionMatch(e,"action")&&e.type!=="submit"&&e.type!=="reset"&&!e.disabled&&e.getAttribute("aria-disabled")!=="true"&&
     !e.closest('a, [data-webbridge-ui], form:has(input[type=password]), form:has(input[autocomplete=one-time-code])')&&!sendIdentity(e)&&!stopIdentity(e);
   if(!allowed(opener))return null;
   for(const role of ["input","send","stop"]){
     try{const control=find(args.elements?.[role]);if(control===opener||opener.contains(control)||control.contains(opener))return null}catch{}
   }
   const fingerprint=JSON.stringify([selector,recorded,args.activation_strategy||"recorded"]);
   const id=typeof args.activation_observation==="string"&&/^[a-f0-9-]{36}$/.test(args.activation_observation)?args.activation_observation:null;
   const stored=id&&activationOptionObservations.get(id);
   const baseline=stored?.fingerprint===fingerprint&&stored.until>=Date.now()?stored:null;
   const expanded=opener.getAttribute("aria-expanded");
   if(["closed","closed_proof"].includes(args.activation_phase)&&expanded==="false"&&![...document.querySelectorAll("button."+family+"-option")].some(visible)){
     if(args.activation_phase==="closed_proof"){
       const label=baseline?.titleKey?modelTriggerAnchors(opener).filter(a=>a.key===baseline.titleKey):[];
       return {closedProof:label.length===1&&label[0].value===baseline?.targetTitle};
     }
     const target={selectors:[selector],tag:"button",role:first.target.role,phase:first.target.phase,detection:"strict",custom_control:false,hints:[]};
     return {target};
   }
   if(expanded!=="true")return null;
   const shown=[...document.querySelectorAll("button."+family+"-option")].filter(visible);
   if(!shown.length||shown.length>20)return null;
   const controls=(opener.getAttribute("aria-controls")||"").split(/\s+/).filter(Boolean);
   const scoped=controls.length?shown.filter(e=>controls.some(id=>document.getElementById(id)?.contains(e))):shown;
   const after=args.activation_phase==="selected";
   const signals=e=>["aria-selected","aria-checked","aria-pressed"].map(attr=>e.getAttribute(attr));
   const positive=e=>signals(e).includes("true")||e.getAttribute("data-state")==="checked"||e.classList.contains("is-selected");
   const consistent=e=>positive(e)&&!signals(e).includes("false")&&e.getAttribute("data-state")!=="unchecked";
   const structured=args.activation_strategy==="structured_option";
   const roster=structured?optionRoster(scoped):null;
   const exact=structured?(roster?scoped.filter((_,i)=>roster[i].source===expected):[]):
     scoped.filter(e=>normalized(e.innerText||"")===expected);
   let candidate=exact.length===1&&allowed(exact[0])?exact[0]:null;
   if(structured&&args.activation_phase==="click_observed_option"){
     if(!candidate||!baseline||baseline.clicked||candidate!==scoped[baseline.index]||
        !optionRosterMatches(scoped,baseline.roster)||!baseline.titleKey)return {clicked:false};
     requireAutomation();
     baseline.clicked=true;
     candidate.click();
     return {clicked:true};
   }
   if(candidate&&!structured){
     // The resolver is part of the proof for a click target, but cannot veto
     // a read-back just because non-identity UI text changed after a click.
     try{if(workflowTarget(option,args)!==candidate)candidate=null}catch{candidate=null}
   }
   if(after&&baseline){
     if(!optionRosterMatches(scoped,baseline.roster))return {observation:"identity_unverified"};
     const same=scoped[baseline.index];
     if(!allowed(same)||candidate&&candidate!==same)return {observation:"identity_unverified"};
     candidate=same;
   }
   if(!candidate)return after?{observation:"identity_unverified"}:null;
   if(!after&&id){
     const roster=optionRoster(scoped),index=scoped.indexOf(candidate);
     // Refuse to pin a partial name, badge, or decorative fragment.
     if(roster&&roster[index]?.source===expected){
       while(activationOptionObservations.size>=24)activationOptionObservations.delete(activationOptionObservations.keys().next().value);
       const chosen=scoped.filter(positive), selectedIndex=chosen.length===1&&consistent(chosen[0])?scoped.indexOf(chosen[0]):-1;
       const names=roster.map(r=>r.anchors[0].value);
       const labels=modelTriggerAnchors(opener);
       const unique=new Set(names).size===names.length&&selectedIndex>=0
         ? labels.filter(a=>a.value===names[selectedIndex]&&labels.filter(b=>b.key===a.key).length===1) : [];
       activationOptionObservations.set(id,{fingerprint,roster,index,titleKey:unique.length===1?unique[0].key:null,targetTitle:names[index],until:Date.now()+60000});
     }
   }
   const selected=consistent(candidate)&&scoped.filter(positive).length===1;
   return {option:true,selected,...(after?{observation:selected?"selected":positive(candidate)?"conflicting_selection":"option_not_selected"}:{})};
 }
 // Read-only state probe. Visibility alone is not evidence that an earlier
 // recorded click is redundant. A subsequent target must belong to this opener.
 function workflowProbe(args){
   const step=args.step;
   try{
     const e=workflowTarget(step,args);
     if(!safe(e)||!visible(e))return {available:false};
     const expanded=e.getAttribute("aria-expanded");
     const popup=e.getAttribute("aria-haspopup"),controlled=(e.getAttribute("aria-controls")||"").split(/\s+/).filter(Boolean);
     const opener=expanded!==null||controlled.length>0||!!popup&&popup!=="false";
     let nextAvailable=false,opensNext=false;
     if(args.next_step){
       try{
         const next=workflowTarget(args.next_step,args);
         nextAvailable=visible(next)&&safe(next);
         if(nextAvailable&&next!==e&&!next.contains(e)&&!e.contains(next)&&opener){
           const owns=controlled.some(id=>document.getElementById(id)?.contains(next));
           const menu=next.closest('[role=menu],[role=listbox],[role=dialog],[role=tree],[role=grid]');
           const separateMenu=menu&&!menu.contains(e);
           // A visible unrelated button (including the original opener) is not
           // evidence that the option in between has been clicked.
           const adjacentValueControl=["range","choose"].includes(args.next_step.operation)&&
             (e.nextElementSibling?.contains(next)||e.previousElementSibling?.contains(next));
           opensNext=!!(owns||!controlled.length&&expanded==="true"&&(separateMenu||adjacentValueControl));
         }
       }catch{}
     }
     const coordinate=Number.isFinite(step.click_x)&&Number.isFinite(step.click_y);
     const selectedOption=e.matches('[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=tab],input[type=radio],input[type=checkbox]');
     const selected=!opener&&!coordinate&&selectedOption&&(e.getAttribute("aria-checked")==="true"||e.getAttribute("aria-selected")==="true"||e.getAttribute("aria-pressed")==="true"||e.getAttribute("data-state")==="checked"||e.checked===true);
     return {available:true,expanded,opener,nextAvailable,opensNext,selected,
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
       if(args.reasoning_preset&&step.operation==="click"&&args.steps[index+1]&&workflowProbe({...args,step,next_step:args.steps[index+1]}).opensNext)continue;
       requireAutomation();if(aborted)throw Error("Workflow cancelled");
       let e,why="Element not found";
       for(let n=0;n<30;n++){requireAutomation();if(aborted)throw Error("Workflow cancelled");try{e=workflowTarget(step,args);break}catch(err){why=err.message;await sleep(100)}}
       if(!e||!safe(e))throw Error("Action target missing or protected: "+why+" (page: "+context+")");
       if(args.dom_generated){
         const action=domRepairAction(e,args),css=step.target.selectors?.[0];
         if(step.operation!=="click"||!action||action.label!==step.target.expected_text||step.target.selectors.length!==1||domRepairSelector(e)!==css)throw Error("Generated DOM action no longer matches approved control");
       }
       if(args.recovery_workflow&&step.operation!=="verify"&&step.operation!=="scroll"){
         for(const role of ["input","send","stop"]){
           let target=null;try{target=find(args.elements?.[role])}catch{}
           if(target&&(target===e||target.contains(e)||e.contains(target)))throw Error("Recovery workflow cannot operate the chat composer or Send/Stop control");
         }
       }
       if(args.reasoning_preset&&["range","choose","verify"].includes(step.operation)&&workflowProbe({...args,step}).matches)continue;
       if(step.operation!=="verify"&&(e.disabled||e.getAttribute("aria-disabled")==="true"))throw Error("Action target disabled");
       e.scrollIntoView({block:"nearest"});
       if(step.operation==="verify"){
         let matched=false;
         for(let n=0;n<20;n++){requireAutomation();if(aborted)throw Error("Workflow cancelled");try{e=workflowTarget(step,args);if(valueOf(e,step.check)===step.fixed_value){matched=true;break}}catch{}await sleep(100)}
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
             requireAutomation();const prior=sliderValue(e);e.dispatchEvent(new KeyboardEvent("keydown",{key:direction,bubbles:true}));e.dispatchEvent(new KeyboardEvent("keyup",{key:direction,bubbles:true}));await sleep(70);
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
           await sleep(60);requireAutomation();
           if(hit.isConnected&&visible(hit)){
             hit.dispatchEvent(new PointerEvent("pointerup",{...init,buttons:0}));
             if(hit.isConnected)hit.dispatchEvent(new MouseEvent("mouseup",{...init,buttons:0}));
             if(hit.isConnected&&visible(hit))hit.dispatchEvent(new MouseEvent("click",{...init,buttons:0,detail:1}));
           }
         }else if(args.reasoning_preset&&(e.hasAttribute("aria-haspopup")||e.hasAttribute("aria-expanded")||e.matches("[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option]")||step.target.custom_control&&e.closest("[role=menu]"))){
           const before=e.getAttribute("aria-expanded"),state=e.getAttribute("data-state");
           const init={bubbles:true,cancelable:true,composed:true,pointerType:"mouse",pointerId:1,isPrimary:true,button:0,buttons:1};
           const allowed=e.dispatchEvent(new PointerEvent("pointerdown",init));
           await sleep(70);requireAutomation();
           if(e.isConnected&&visible(e)){
             const checked=e.getAttribute("aria-checked"),selected=e.getAttribute("aria-selected");
             const up=e.dispatchEvent(new PointerEvent("pointerup",{...init,buttons:0}));
             await sleep(30);requireAutomation();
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
 // Read-only readiness check on a newly opened, authorized tab.
 function siteHealth(args){
   context=phaseFor(args);
   const config=args.fallback?.site_health||{},elements={};
   const visibleSelector=selector=>{try{return [...document.querySelectorAll(selector)].some(e=>visible(e)&&!e.closest("[data-webbridge-ui]"))}catch{return null}};
   const observed={};
   for(const c of (args.recorded_indicators||[]).slice(0,64)){
     if(typeof c.id==="string"&&typeof c.selector==="string")observed[c.id]=indicatorState(c.text?"wb-text:"+JSON.stringify(c.text):c.selector);
   }
   const fatal=args.fallback?.enabled?(args.fallback.fatal_indicators||[]).find(c=>visibleSelector(c.selector)===true):null;
   if(fatal)return {ready:false,reason:"fatal_indicator",indicator:fatal.name,elements,observed};
   if(args.session_probe&&[...document.querySelectorAll('input[type=password],input[autocomplete=current-password]')].some(visible))return {ready:false,reason:"possible_login_required",elements,observed};
   try{const input=find(args.elements.input);elements.input=input.disabled||input.readOnly||input.getAttribute("aria-disabled")==="true"?"disabled":"available"}catch{elements.input="missing"}
   if(config.require_send){try{find(args.elements.send);elements.send="available"}catch{elements.send="missing"}}
   for(const [i,c] of (config.indicators||[]).entries()){
     const found=visibleSelector(c.selector);elements["indicator_"+(i+1)]=found===true?"available":found===false?"missing":"invalid_selector";
   }
   const ready=Object.values(elements).every(v=>v==="available");
   return {ready,reason:ready?"ok":Object.values(elements).includes("invalid_selector")?"invalid_selector":"elements_missing",elements,observed};
 }
 function health(args){
   const elements={};for(const [role,locator] of Object.entries(args.elements||{})){
     try{if(role==="response"){if(!responseMapping(locator,args.session?.semantic_fallback!==false).matches.length)throw Error("Element not found; add a hint or recapture")}else find(locator);elements[role]="available"}catch(e){elements[role]=e.message}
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
   if(m.type==='agent_manual_control'){manualControl=m.enabled===true;if(manualControl){stopLiveWatch();cancel?.()}reply({result:true});return}
   if(m.type==='agent_cancel'){stopLiveWatch();cancel?.();return}
   if(m.type==='agent_stop_generation'){try{requireAutomation();context=phaseFor(m.args);reply({result:stopGeneration(m.args)})}catch(e){reply({error:e.message})}return}
   if(m.type!=='agent_command')return;
   if(manualControl&&m.command!=='stream_watch_stop'){reply({error:'manual_control: Tab released for manual control'});return}
   uiLang=m.language==="fa"?"fa":"en";
   context=m.args?.session?phaseFor(m.args):'any';
   if(cancel&&m.command!=='chat_snapshot'){reply({error:'Tab is busy'});return}
   if(m.command==='stream_watch_start'||m.command==='stream_watch_stop'){try{reply({result:m.command==='stream_watch_start'?startLiveWatch(m.args):(stopLiveWatch(m.args.watch_id),{watching:false})})}catch(e){reply({error:e.message})}return}
   const task=(m.command==='chat_ready'||m.command==='idle_ready')?Promise.resolve((()=>{const snap=snapshot(m.args);let reason="";try{const input=find(m.args.elements.input);if(input.disabled||input.readOnly)reason="input_disabled";else if(snap.stop||snap.thinking)reason="generation_active";else if(snap.responses.length)reason="existing_response";else if(m.command==="idle_ready"){if(phaseFor(m.args)!=="home")reason="not_home";else if(m.args.elements.private_indicator&&health(m.args).elements.private_indicator==="available")reason="private_active";else reason=idleComposerStatus(input)}}catch{reason="input_missing"}return {ready:!reason,reason}})()):m.command==='chat_prepare'?prepare(m.args):m.command==='chat_submit'?submit(m.args):m.command==='submission_state'?Promise.resolve(submissionState(m.args)):m.command==='site_health'?Promise.resolve(siteHealth(m.args)):m.command==='chat_snapshot'?Promise.resolve(snapshot(m.args)):m.command==='repair_response_candidate'?Promise.resolve(repairResponseCandidate(m.args)):m.command==='repair_composer_candidate'?Promise.resolve(repairComposerCandidate(m.args)):m.command==='repair_structure'?Promise.resolve(repairStructure(m.args)):m.command==='capture'?capture(m.args.role):m.command==='chat'?chat(m.args,m.id):m.command==='record'?record():m.command==='activation_repair_probe'?Promise.resolve(activationRepairProbe(m.args)):m.command==='workflow_probe'?Promise.resolve(workflowProbe(m.args)):m.command==='workflow'?workflow(m.args):m.command==='health'?Promise.resolve(health(m.args)):Promise.reject(Error('Unsupported command'));
   task.then(result=>reply({result}),e=>reply({error:e.message}));return true;
 });
})();
