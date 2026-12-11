const a=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const worker=fs.readFileSync('/work/worker.js','utf8'),agent=fs.readFileSync('/work/agent.js','utf8');
const extract=(s,from,to)=>s.slice(s.indexOf(from),s.indexOf(to,s.indexOf(from)));
const origin='https://fixture.test',home=origin+'/',profile='profile',target={profile,url:home,home_url:home,version:8,elements:{input:{selector:'#provided'}}};
const ws={},tabs=new Map(),ownedTabs=new Map(),idleTabs=new Map(),idleClaims=new Map(),idleRetry=new Map(),reports=[],calls=[];
let response={ready:true}, hang=false, afterProbe=null,scheduled=0;
const ctx=vm.createContext({Date,URL,Promise,console,IDLE_CLAIM_PROBE_MS:30,
 idleTabs,idleClaims,idleRetry,ownedTabs,idleTargets:[target],socket:ws,idleEpoch:1,idleEnabled:true,state:{clientId:'client'},
 async restoreIdleOwnership(){},idleBusy:()=>false,idleOrigin:s=>new URL(s).origin,idleHome:s=>new URL(s).href,idleTargetKey:t=>String(t.version),
 async rememberOwned(id,origin,role,extra){Object.assign(ownedTabs.get(id),{role,...extra})},async saveOwned(x){return x},
 scheduleIdle(){scheduled++},async persistIdle(){},idleReport(...v){reports.push(v)},
 manualHeld:()=>false,groupReleased:()=>false,idleEligible:(e,t)=>!!t&&!t.discarded&&t.url===home,
 chrome:{permissions:{contains:async()=>true},tabs:{get:async id=>({...tabs.get(id)})}},
 async agentCall(job,operation,args,retry){calls.push([job.tab,operation,args,retry]);if(hang)return new Promise(()=>{});afterProbe?.();return response},
 async withBrowserTimeout(p,ms){return Promise.race([p,new Promise((_,j)=>setTimeout(()=>j(Error('timed out')),ms))])}
});
vm.runInContext(extract(worker,'function idleUserEvidence(','async function finishIdleClaim('),ctx);
function spare(id){
 idleTabs.clear();idleClaims.clear();tabs.clear();ownedTabs.clear();idleRetry.clear();
 const e={id,origin,home,resolvedHome:home,client:'client',ready:true,targetKey:'8'};
 idleTabs.set(origin,e);ownedTabs.set(id,{id,role:'idle',token:'positive-marker'});
 tabs.set(id,{id,active:false,groupId:90,windowId:2,url:home});
 return e;
}
(async()=>{
 spare(1);
 const clean=await ctx.takeIdle(origin,home,{elements:{input:{selector:'#wrong'}}},ws,profile);
 a.equal(clean.id,1);a.equal(idleClaims.get(1).id,1);a.equal(calls[0][1],'idle_ready');
 a.equal(calls[0][2].elements.input.selector,'#provided');a.equal(calls[0][3],false);
 spare(2);response={ready:false,reason:'draft_present'};
 a.equal(await ctx.takeIdle(origin,home,{},ws,profile),null);
 a.equal(ownedTabs.get(2).role,'idle_protected');a.equal(ownedTabs.get(2).token,'positive-marker');
 a.ok(tabs.has(2)&&!idleTabs.has(origin)&&!idleClaims.has(2));
 const draftReport=reports.at(-1);a.equal(draftReport[1],'draft_present');
 spare(3);hang=true;const start=Date.now();
 a.equal(await ctx.takeIdle(origin,home,{},ws,profile),null);
 a.ok(Date.now()-start<180);
 a.equal(ownedTabs.get(3).idleUncertain,true);a.equal(idleTabs.get(origin).ready,false);a.ok(idleRetry.has(origin));
 hang=false;spare(4);response={ready:true};afterProbe=()=>{tabs.get(4).active=true};
 a.equal(await ctx.takeIdle(origin,home,{},ws,profile),null);a.equal(ownedTabs.get(4).role,'idle_protected');
 spare(5);tabs.get(5).active=true;const before=calls.length;
 a.equal(await ctx.takeIdle(origin,home,{},ws,profile),null);a.equal(calls.length,before);
 a.equal(ownedTabs.get(5).role,'idle_protected');
 const agentCtx=vm.createContext({composerValues(input,allowSelection){a.equal(allowSelection,false);return input.testValues},
   normalizedComposer:v=>String(v),composerDecoration:(input,e)=>e.decoration===true});
 vm.runInContext(extract(agent,' function idleComposerStatus(',' async function waitForEmpty('),agentCtx);
 function draft(testValues,nonText=[]){return agentCtx.idleComposerStatus({testValues,querySelectorAll:()=>nonText})}
 a.equal(draft(['']),'');a.equal(draft(['user draft']),'draft_present');a.equal(draft(['\n']),'draft_present');
 a.equal(draft([]),'composer_not_ready');a.equal(draft([''],[{}]),'draft_present');
 a.match(agent,/if\(!allowSelection\)return structured!==""\?\[structured\]:\[\];\s*const full=cmFullText/);
 console.log('clean / draft with positive marker / no mutation / timeout / foreground / rich composer: PASS');
})().catch(err=>{console.error(err);process.exit(1)});
