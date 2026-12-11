import fs from 'node:fs';
import assert from 'node:assert/strict';
const source=fs.readFileSync('/src/worker.js','utf8');
const code=source.slice(source.indexOf('async function ruleHealthProbe('),source.indexOf('\n// A short-lived, per-tab journal',source.indexOf('async function ruleHealthProbe(')));
const ws={};const origin='https://fixture.test';const socket=ws;
const manualTabs=new Set(),ownedTabs=new Map(),accountLocks=new Map(),openingOrigins=new Map(),siteHealthJobs=new Map(),jobs=new Map(),studioTabs=new Set();
let chats=0,activations=0,reads=0,healths=0,created=0,disposed=0;
const chrome={permissions:{contains:async()=>true},tabs:{get:async()=>({id:1,url:origin+'/',pinned:false,audible:false}),sendMessage:async()=>{}},scripting:{executeScript:async()=>{throw Error('Unexpected mutation')}}};
const smartTabLimit=0,checkJob=()=>{},manualHeld=()=>false,idleOrigin=u=>new URL(u).origin;
const waitForTab=async()=>{},managedActivity=async()=>{},saveOwned=async()=>{},pause=async()=>{};
const createManagedTab=async()=>{created++;ownedTabs.set(1,{role:'health',origin});return {id:1}};
const disposeOwned=async()=>{disposed++;ownedTabs.delete(1);return true};
const runWorkflow=async(job,args)=>{activations++;assert.equal(args.action,'activate_model')};
const runChat=async()=>{chats++;throw Error('Unexpected chat')};
const agentCall=async(job,command,args)=>{
 if(command==='site_health'){healths++;return {ready:true,reason:'ok'}}
 if(command==='chat_snapshot'){reads++;assert.deepEqual(args.observation_selectors,['#quota']);return {selectorStates:{'#quota':true}}}
 throw Error('Unexpected command '+command)
};
const probe=eval('('+code+')');
const message={id:'fixture',profile:'profile',url:origin+'/',args:{observation_only:true,repair_actions:[],observation_selectors:['#quota'],activation_steps:[{operation:'click'}]}};
assert.deepEqual(await probe(ws,message,origin),{status:'observed',states:{'#quota':true}});
assert.deepEqual({chats,activations,reads,healths,created,disposed},{chats:0,activations:1,reads:1,healths:1,created:1,disposed:1});
assert.equal(jobs.size,0);assert.equal(siteHealthJobs.size,0);
await assert.rejects(()=>probe(ws,{...message,args:{...message.args,repair_actions:['reset_site_data']}},origin),/Observation cannot run recovery actions/);
assert.equal(created,1);
console.log('PASS production worker observation-only path: activation, fresh snapshot, cleanup, no prompt or recovery action');
