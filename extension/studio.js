(() => {
 if(globalThis.__wbStudioHost){globalThis.__wbStudioHost.show();return}
 const host=document.createElement("div");host.dataset.webbridgeUi="studio";
 host.style.cssText="all:initial!important;position:fixed!important;top:16px!important;right:16px!important;z-index:2147483646!important;width:min(366px,calc(100vw - 32px))!important;height:calc(100vh - 32px)!important;display:block!important;pointer-events:auto!important;color-scheme:dark!important;";
 const root=host.attachShadow({mode:"closed"});
 const iframe=document.createElement("iframe");
 iframe.title="WebBridge Studio";
 iframe.style.cssText="all:initial;display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:dark;pointer-events:auto;";
 iframe.src=chrome.runtime.getURL("studio.html")+"?site="+encodeURIComponent(location.origin+location.pathname);
 root.append(iframe);document.documentElement.append(host);
 let ready=false, closed=false;
 const set=(k,v)=>host.style.setProperty(k,v,"important");
 const show=()=>{closed=false;set("display","block")};
 const hide=()=>set("display","none");
 const clamp=()=>{const r=host.getBoundingClientRect();if(r.right>innerWidth){set("left","auto");set("right","12px")}if(r.bottom>innerHeight)set("top",Math.max(0,innerHeight-r.height-12)+"px")};
 window.addEventListener("resize",clamp);
 chrome.runtime.onMessage.addListener((m,s,reply)=>{
   if(s.id!==chrome.runtime.id||m.type!=="studio_host")return;
   if(m.operation==="visibility"){if(!closed)m.data.visible?show():hide()}
   else if(m.operation==="close"){closed=true;hide()}
   else if(m.operation==="frame_ready"){ready=true;show()}
   else if(m.operation==="resize"){set("height",Math.max(48,Math.min(innerHeight-32,m.data.height))+"px");clamp()}
   else if(m.operation==="move"){
     const r=host.getBoundingClientRect();set("right","auto");set("left",Math.max(0,Math.min(innerWidth-r.width,r.left+m.data.dx))+"px");set("top",Math.max(0,Math.min(Math.max(0,innerHeight-r.height),r.top+m.data.dy))+"px");
   }
   reply({ok:true});
 });
 globalThis.__wbStudioHost={show,ready:()=>ready};
})();
