const a=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const s=fs.readFileSync('/work/worker.js','utf8'), extract=(from,to)=>s.slice(s.indexOf(from),s.indexOf(to,s.indexOf(from)));
const tabs=new Map(),groups=new Map(),ownedTabs=new Map(),manual=new Set(),busy=new Set(),borrowed={},groupCalls=[],removed=[],listeners={};
let nextGroup=100,updated=[],markerMiss=false;
const origin='https://fixture.test';
const get=(map,id)=>map.has(id)?Promise.resolve({...map.get(id)}):Promise.reject(Error('not found'));
const chrome={
 runtime:{onStartup:{addListener:f=>listeners.start=f},onInstalled:{addListener:f=>listeners.install=f}},
 tabs:{onDetached:{addListener:f=>listeners.detached=f},async query(){return Array.from(tabs.values(),x=>({...x}))},get:id=>get(tabs,id),
 async group(args){
   groupCalls.push(args);
   a.ok(!('active' in args));a.ok(args.tabIds.every(id=>ownedTabs.has(id)&&!tabs.get(id).pinned&&!tabs.get(id).incognito));
   const group=args.groupId??nextGroup++,win=args.createProperties?.windowId??groups.get(group).windowId;
   a.ok(args.tabIds.every(id=>tabs.get(id).windowId===win));
   for(const id of args.tabIds)tabs.get(id).groupId=group;
   groups.set(group,{id:group,windowId:win});
   return group;
 },async remove(id){removed.push(id);tabs.delete(id)}},
 tabGroups:{onRemoved:{addListener:f=>listeners.removed=f},get:id=>get(groups,id),async update(id,update){updated.push([id,update]);Object.assign(groups.get(id),update)}},
 storage:{session:{get:async()=>borrowed},local:{get:async()=>({})}}
};
const context=vm.createContext({chrome,console,URL,Date,setTimeout,clearTimeout,ownedTabs,busy,
 state:{clientId:'fixture'},ownershipReady:true,
 async saveOwned(record){return record},scheduleIdle(){},
 manualHeld:id=>manual.has(id),groupReleased:id=>ownedTabs.get(id)?.groupReleased===true,
 idleProtected:id=>busy.has(id),recoveryProtected:meta=>!!meta?.recover,
 idleOrigin:value=>{try{return new URL(value).origin}catch{return ''}},
 tabMarker:async id=>markerMiss?null:ownedTabs.get(id)?.token,
 async forgetOwned(id){ownedTabs.delete(id)}
});
vm.runInContext(extract('// Tab-group presentation','const manualTabs=')+
 extract('const disposingOwned=new Set();','async function sweepDiscardedOwned()'),context);
const owner=(id,role,windowId=1,ext={},extra={})=>{
 tabs.set(id,{id,windowId,groupId:-1,url:origin+'/test#content',status:'complete',...ext});
 if(role)ownedTabs.set(id,{id,token:'token-'+id,client:'fixture',role,origin,...extra});
};
(async()=>{
 for(const [i,role] of ['idle','claim','pending','conversation','health','studio','profile','discard'].entries())owner(i+1,role,1);
 owner(20,'health',2);owner(30,null,1);owner(31,'conversation',1,{pinned:true});
 owner(32,'conversation',1,{incognito:true});owner(33,'conversation',1,{}, {manual:true});manual.add(33);
 owner(34,null,1,{groupId:48});groups.set(48,{id:48,windowId:1,title:'WebBridge',color:'cyan'});
 owner(35,'pending',1,{url:'https://outside.test/'});
 owner(36,'pending',1,{url:'',pendingUrl:origin+'/'});
 await context.reconcileManagedGroups();
 const group=tabs.get(1).groupId;
 a.equal(groupCalls.length,2);a.ok(group>=100);a.ok(tabs.get(20).groupId!==group);
 for(let i=1;i<=8;i++)a.equal(tabs.get(i).groupId,group);
 for(const id of [30,31,32,33,35])a.equal(tabs.get(id).groupId,-1);
 a.equal(tabs.get(34).groupId,48);a.equal(tabs.get(36).groupId,group);
 a.equal(updated.length,2);a.equal(updated[0][1].title,'WebBridge');
 tabs.get(4).groupId=-1;
 await context.reconcileManagedGroups();
 a.equal(ownedTabs.get(4).groupReleased,true);a.equal(tabs.get(4).groupId,-1);
 owner(40,'health',1);await context.reconcileManagedGroups();a.equal(tabs.get(40).groupId,group);
 context.ownershipReady=false;owner(41,'studio',1);await context.reconcileManagedGroups();a.equal(tabs.get(41).groupId,-1);
 context.ownershipReady=true;await context.reconcileManagedGroups();a.equal(tabs.get(41).groupId,group);
 listeners.install();await new Promise(r=>setTimeout(r,110));a.equal(tabs.get(41).groupId,group);
 listeners.detached(41);await new Promise(r=>setTimeout(r,0));a.equal(ownedTabs.get(41).groupReleased,true);
 for(const tab of tabs.values())if(tab.groupId===group)tab.groupId=-1;groups.delete(group);
 listeners.removed();await new Promise(r=>setTimeout(r,110));a.equal(tabs.get(2).groupId,-1);a.equal(ownedTabs.get(2).groupReleased,true);
 owner(42,'health',1);await context.reconcileManagedGroups();a.notEqual(tabs.get(42).groupId,group);a.ok(tabs.get(42).groupId>=100);
 for(const [i,opts] of [[60,{active:true}],[61,{pinned:true}],[62,{audible:true}],[63,{incognito:true}],[64,{status:'loading'}]])owner(i,'discard',1,opts);
 owner(65,'discard');manual.add(65);
 owner(66,'discard');busy.add(66);
 owner(67,'discard',1,{}, {groupReleased:true});
 owner(68,'discard',1,{}, {meta:{recover:true}});
 owner(69,'discard');borrowed.profile_69=69;owner(70,'discard');borrowed.studio_70=true;
 for(let id=60;id<=70;id++)a.equal(await context.disposeOwned(ownedTabs.get(id)),false,'protected id '+id);
 owner(71,'discard');markerMiss=true;a.equal(await context.disposeOwned(ownedTabs.get(71)),false);
 markerMiss=false;a.equal(await context.disposeOwned(ownedTabs.get(71)),true);
 a.deepEqual(removed,[71]);a.ok(s.includes('const record=tab&&ownedTabs.get(tab.id);'));
 console.log('group all owned roles per window, exclude user/manual/pinned, recover after reconnect/install and native group deletion, terminal cleanup safety: passed');
})().catch(err=>{console.error(err);process.exit(1)});
