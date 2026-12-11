import fs from 'node:fs';
import assert from 'node:assert/strict';
const source=fs.readFileSync('/src/worker.js','utf8');
const fn=(name,next)=>source.slice(source.indexOf('async function '+name+'('),source.indexOf(next,source.indexOf('async function '+name+'(')));
let clock=100000;
const realDate=Date;globalThis.Date=class extends realDate{static now(){return clock}};
const pause=async ms=>{clock+=ms};
const checkJob=()=>{};
const waitStreamChange=async(job,ms)=>{clock+=Math.max(ms,250)};
const baseline={doc:'document',responses:[],reasoning:[],submission:{composer:'unchanged',matchingUsers:0},prepare_ms:1,paste_ms:1,snapshot_ms:1};
let clicks=0,submitted=false;
const agentCall=async(job,command,args)=>{
 if(command==='chat_prepare')return baseline;
 if(command==='chat_submit'){clicks++;submitted=true;return {}}
 if(command==='submission_state')return {composer:'empty',matchingUsers:1,generating:true,stop:true,responses:0};
 if(command==='stream_watch_start')return {watching:true};
 if(command==='chat_snapshot')return {...baseline,responses:submitted?[{id:2,text:'complete answer'}]:[],stop:null,thinking:false,complete:null};
 throw Error('Unexpected '+command)
};
const reportObservation=async()=>{};
const runChat=eval('('+fn('runChat','\nasync function startSession(')+')');
const events=[];
const answer=await runChat({streamId:'fixture'},{prompt:'request',elements:{stop:{}},session:{strict_completion:true,quiet_seconds:6}},(type,data)=>events.push({type,...data}));
assert.equal(answer,'complete answer');assert.equal(clicks,1);assert.ok(clock<110000,clock);
assert.ok(events.some(e=>e.type==='rpc_delta'&&e.text===answer));
console.log('PASS strict completion remembers Stop seen during send confirmation');

const profile='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',conversation='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',key='conversation_'+profile+'_'+conversation,origin='https://fixture.test';
const bindings={[key]:2,['ttl_meta_'+key]:{tab:1,clientId:'client',last:0,lease:0,origin}};
const jobs=new Map(),openingKeys=new Set(),openingOrigins=new Map(),ownedTabs=new Map(),idleClaims=new Map(),idleTabs=new Map(),siteHealthJobs=new Map(),accountLocks=new Map(),studioTabs=new Set(),ttlClosing=new Set();
let ttlSweeping=false,ownershipReady=true;
const state={clientId:'client',status:'connected'};
const idleStorageKey='idle',ttlKey=k=>'ttl_meta_'+k,expiredKey=k=>'expired_'+k,ttlDue=()=>true;
const manualHeld=()=>false,isIdleOwned=()=>false,idleProtected=()=>false;
const storageView=k=>k===null?{...bindings}:Object.fromEntries((Array.isArray(k)?k:[k]).map(x=>[x,bindings[x]]));
let removed=0;
const chrome={storage:{session:{get:async k=>storageView(k),set:async o=>Object.assign(bindings,o),remove:async k=>{for(const x of(Array.isArray(k)?k:[k]))delete bindings[x]}},local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}},tabs:{get:async id=>({id,url:origin+'/',status:'complete'}),remove:async()=>{removed++;throw Error('Unexpected close')},create:async()=>({id:9,url:origin+'/'}),sendMessage:()=>new Promise(()=>{})},permissions:{contains:async()=>true}};
const ttlEvents=[];const ttlReport=(id,reason)=>ttlEvents.push(reason);
const saveOwned=async()=>{},forgetOwned=async()=>{},persistExpired=async()=>{};
const idleOrigin=u=>new URL(u).origin;
const expire=eval('('+fn('expireConversations','\nsetInterval(')+')');
await expire();
assert.equal(bindings[key],2);assert.equal(bindings['ttl_meta_'+key],undefined);assert.equal(removed,0);assert.deepEqual(ttlEvents,['binding_reconciled']);
console.log('PASS stale TTL metadata removed without closing or rebinding tab');

// keep simulated clock for RPC fixture
let socket;const sent=[];
const ws={readyState:1,send:raw=>sent.push(JSON.parse(raw))};socket=ws;globalThis.WebSocket={OPEN:1};
const touchConversation=async()=>{},managedActivity=async(job,active)=>active?undefined:new Promise(()=>{});
const finishOpening=(k,o)=>{openingKeys.delete(k);openingOrigins.delete(o)};
const scheduleIdle=()=>{},rememberOwned=async()=>{};
const withBrowserTimeout=(promise,ms,label)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error(label)),20))]);
const rpc=eval('('+fn('rpc','\nfunction studioRequest(')+')');
const start=realDate.now();
await Promise.race([rpc(ws,{id:'chat',command:'chat',profile,url:origin+'/',args:{conversation,prompt:'request',elements:{},session:{strict_completion:true}}}),new Promise((_,reject)=>setTimeout(()=>reject(Error('terminal result blocked')),2000))]);
// runChat above uses real Date again, so strict quiet is 1.4s; cleanup
// watch and UI promises intentionally never settle.
assert.ok(sent.some(x=>x.type==='rpc_result'&&x.result==='complete answer'),sent);
assert.equal(jobs.size,0);
console.log('PASS terminal result independent of hung observer and activity cleanup');
await rpc(ws,{id:'reload',command:'reload',profile,url:origin+'/',args:{}});
assert.equal(bindings['profile_'+profile],9);
assert.ok(sent.some(x=>x.id==='reload'&&x.type==='rpc_result'&&x.result.status==='reopened'));
assert.equal(removed,0);
console.log('PASS missing dedicated profile recreated without touching conversation');
