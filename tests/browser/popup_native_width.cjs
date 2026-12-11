const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {chromium}=require('/app/node_modules/playwright');
const wait=async(f,ms=12000)=>{const end=Date.now()+ms;while(Date.now()<end){const v=f();if(v)return v;await new Promise(r=>setTimeout(r,100))}throw Error('Target not found')};
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wb-popup-')), ext=path.join(root,'extension'), prof=path.join(root,'profile');
 fs.cpSync('/src',ext,{recursive:true});
 const manifest=path.join(ext,'manifest.json'), m=JSON.parse(fs.readFileSync(manifest));
 m.host_permissions=[...new Set([...(m.host_permissions||[]),'http://127.0.0.1/*'])]; fs.writeFileSync(manifest,JSON.stringify(m));
 const server=http.createServer((q,s)=>s.end('<!doctype html><title>Fixture page</title>')).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 console.log("launching X11 chromium");
 const c=await chromium.launchPersistentContext(prof,{headless:false,channel:'chromium',viewport:null,args:['--no-sandbox','--disable-dev-shm-usage','--window-size=760,540','--force-device-scale-factor=2','--disable-extensions-except='+ext,'--load-extension='+ext]});
 try{
  console.log("browser launched");
  const p=c.pages()[0];await p.goto('http://127.0.0.1:'+server.address().port);await p.bringToFront();
  const worker=await wait(()=>c.serviceWorkers().find(w=>w.url().endsWith('/worker.js')));
  console.log("worker found");
  const lang=process.env.TEST_LANG||'en';
  await worker.evaluate(async lang=>{await initialized;await chrome.storage.local.set({wb_language:lang});state={...state,status:'connected',clientName:'Laptop',clientId:'fixture',latestVersion:'0.7.77'}},lang);
  console.log("worker configured");
  await worker.evaluate(()=>chrome.action.openPopup());
  console.log("action popup opened"); await new Promise(r=>setTimeout(r,700)); require("node:child_process").execFileSync("python3",["/xshot.py","/shots/native-"+(process.env.BASELINE?"before":"after")+"-"+lang+".png"]); console.log("captured X11");
 }finally{await c.close();server.close();fs.rmSync(root,{recursive:true,force:true})}
})().catch(err=>{console.error(err);process.exit(1)});
