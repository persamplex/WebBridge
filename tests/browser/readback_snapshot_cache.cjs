const {strict:assert}=require('node:assert'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(process.argv[2]||'/work/extension/worker.js','utf8');
const readback=source.slice(source.indexOf('function recoverySnapshotReader('),source.indexOf('async function rpc(ws,m)'));
assert.match(readback,/Date\.now\(\)\+22000/);
const current={a:1,b:2},same={b:2,a:1},other={a:3},session={quiet_seconds:3};
let now=0,calls=[],events=[],scenario='wrong',tick=0;
const job={conversationKey:'binding',tab:99,origin:'https://test.invalid'};
const ctx=vm.createContext({
 Date:{now:()=>now},performance:{now:()=>now},Map,JSON,Number,Math,URL,
 MANUAL_ERROR:'manual_control: Tab released for manual control',
 pause:async ms=>{now+=ms;tick++},
 checkJob:()=>{if(scenario==='manual')throw Error('manual_control: Tab released for manual control')},
 agentCall:async (_job,command,args)=>{
   calls.push({tick,command,mapping:args.elements,session:args.session});
   if(scenario==='flaky'&&calls.length===1)throw Error('transient');
   const late=tick>=4;
   return {doc:'doc',url:'https://test.invalid/c',stop:scenario==='late'&&tick<8,complete:scenario==='late'&&tick>=8,
     turnProof:{user:'expected'},proof:scenario==='late'&&late?{match:true,hashes:['expected'],following:1,answer:'late response'}:{match:true,hashes:['wrong'],following:1,answer:'another turn'}};
 },
 readResponseEntry:async()=>({key:'binding',origin:job.origin,tab:99,baseline:{doc:'doc',complete:false},anchor:{},prompt:'synthetic'}),
 durableProof:async snap=>snap.proof,sameHashes:(a,b)=>a[0]===b[0],verifiedAppend:()=>false,anchoredAnswer:()=>null,newUserProof:()=>false,
 persistResponseEntry:async()=>{},publishRecovery:async()=>{},contextCheckpoint:async()=>null
});
vm.runInContext(readback,ctx);
const base={turn_token:'token',elements:current,original_elements:same,session,original_session:session,recovery_evidence:{
 token:'token',doc:'doc',base_url:'https://test.invalid/c',before:[],legacy_before:{},legacy_anchor:{},anchor:{hashes:['expected'],url:'https://test.invalid/c'}
}};
const run=args=>ctx.recoverResponse(job,args,(type,result)=>events.push({type,result}));
const metric=()=>events.filter(x=>x.type==='rpc_progress').at(-1).result.readback_metric;
function reset(next){now=0;calls=[];events=[];scenario=next;tick=0}
(async()=>{
 await assert.rejects(run(base),/not yet verifiable; message not replayed/);
 assert.equal(metric().reason,'verification_deadline');
 assert.equal(metric().elapsed_ms,22000);
 assert.equal(metric().snapshot_reads,metric().polls);
 assert.ok(metric().cache_hits>0);
 assert.ok(calls.every(x=>x.command==='chat_snapshot'));
 assert.equal(events.filter(x=>x.type==='rpc_progress').length,1);
 reset('wrong');
 await assert.rejects(run({...base,original_elements:other,original_session:{quiet_seconds:9}}),/not yet verifiable/);
 assert.equal(calls.filter(x=>x.tick===0).length,3); // current, original+original session, original+current session
 reset('late');
 const result=await run(base);
 assert.equal(result.answer,'late response');
 assert.equal(metric().reason,'verified');
 assert.ok(tick>=8&&now<22000);
 reset('manual');
 await assert.rejects(run(base),/manual_control/);
 assert.equal(calls.length,0);
 assert.equal(metric().reason,'manual_hold');
 reset('flaky');
 const a=ctx.recoverySnapshotReader(job,{snapshot_reads:0,cache_hits:0});
 await assert.rejects(a(base),/transient/);
 await a(base);
 assert.equal(calls.length,2);
 console.log('PASS readback retains proof/deadline/manual barriers, deduplicates mapping/session reads, reports bounded terminal metrics');
})().catch(err=>{console.error(err);process.exit(1)});
