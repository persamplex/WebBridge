(async () => {
 const {t,error,init,toggle,staticMarkup}=WB_I18N;await init();
 if(globalThis.__wbStudio){globalThis.__wbStudio.show();return}
 const params=new URLSearchParams(location.search);
 const pageURL=new URL(params.get("site")||"https://invalid.example");
 const root=document.body;
 const frameSend=async(operation,data={})=>{
   const r=await chrome.runtime.sendMessage({type:"studio_frame",operation,data});
   if(!r||r.error)throw Error(r?.error||"Studio unavailable");
   return r.result;
 };
 const tools={
   busy:()=>false,
   capture:(role,manual=false,override=null)=>frameSend("local_capture",{role,manual,captureScope:capturePhase,session:config(),elements:override||currentElements()}),
   testLocator:(loc,index=null,highlight=true)=>frameSend("local_test",{locator:loc,index,highlight,phase:currentPhase(),session:config(),elements:currentElements()}),
   record:(preset=false,manual=false)=>frameSend("local_record",{preset,manual,captureScope:capturePhase,session:config(),elements:currentElements()}),
   workflow:args=>frameSend("local_workflow",{...args,session:config(),elements:currentElements()})
 };
 const host={style:{set display(value){}}};
 const style=document.createElement("style");style.textContent=`
 html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;color-scheme:dark;font:13px/1.45 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#eaf1fa;letter-spacing:normal;text-align:left}*{box-sizing:border-box}button,input,select{font:inherit}button{cursor:pointer}button:disabled{opacity:.42;cursor:not-allowed}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #65e4c6;outline-offset:2px}
 .panel{color:#eaf1fa;background:#101b2c;border:1px solid #344d60;box-shadow:0 12px 48px #0007;border-radius:16px;overflow:hidden;animation:appear .24s cubic-bezier(.2,.8,.2,1);max-height:100vh;display:flex;flex-direction:column}
 header{display:flex;align-items:center;justify-content:space-between;padding:12px 13px;border-bottom:1px solid #26384b;background:linear-gradient(125deg,#18333c,#142134);gap:8px;cursor:grab;user-select:none}header strong{display:block;font-size:14px;letter-spacing:-.3px}header small{color:#9db1c4;font-size:10px;display:block;margin-top:3px}.brand{display:flex;gap:8px;align-items:center;min-width:0}.logo{width:32px;height:32px;background:#1a3e3d;border:1px solid #457b73;border-radius:9px;display:grid;place-items:center;color:#65e4c6;font-weight:800;font-size:16px}.head-actions{display:flex;gap:5px}.icon{background:#152638;border:1px solid #34495c;color:#b9cadb;border-radius:7px;min-width:26px;height:27px}.icon:hover{border-color:#65e4c6;color:#65e4c6}
 .body{padding:14px;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#385263 transparent}.eyebrow{font-size:10px;color:#7acdbb;letter-spacing:1.4px;font-weight:700}h2,h3,p{margin:0}h2{font-size:21px;line-height:1.2;font-weight:720;letter-spacing:-.6px;margin:5px 0 6px}p{color:#9bafc3;line-height:1.45;font-size:12px}label{display:block;font-size:11px;color:#aabed2;margin:9px 0 5px;font-weight:600}input,select{width:100%;height:34px;background:#0b1524;color:#e8f1fa;border:1px solid #33475d;border-radius:7px;padding:6px 9px;outline:none;min-width:0}input:focus,select:focus{border-color:#65e4c6}
 .btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid #344a61;border-radius:7px;background:#18283b;color:#d4e4f1;padding:6px 9px;min-height:29px;font-size:11px;font-weight:650;transition:background .16s,transform .16s,border .16s;white-space:nowrap}.btn:not(:disabled):hover{transform:translateY(-1px);border-color:#65e4c6;color:#65e4c6}.primary{background:#65e4c6;border-color:#65e4c6;color:#102e28}.primary:not(:disabled):hover{background:#91f5dd;color:#102e28}.wide{width:100%;margin-top:9px}.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.row input,.row select{flex:1;min-width:80px}.notice{font-size:11px;line-height:1.4;border-radius:8px;padding:9px;margin:9px 0;background:#153b35;border:1px solid #387a6d;color:#b6f2e3;overflow-wrap:anywhere;animation:appear .2s}.notice.bad{background:#492a36;border-color:#8e4d59;color:#ffd2d4}.notice:empty{display:none}.progress{height:4px;background:#283a4e;border-radius:6px;overflow:hidden;margin:10px 0}.progress span{height:100%;display:block;background:linear-gradient(90deg,#35ad99,#79f5d6);border-radius:6px;transition:width .35s}.modelhead{display:flex;justify-content:space-between;align-items:center;gap:7px;margin-bottom:8px}.pill{padding:4px 8px;border-radius:15px;font-size:10px;font-weight:650;color:#a7bacd;background:#233449;white-space:nowrap}.pill.ready{color:#75ecd1;background:#19453e}.pill.error{color:#ffb1b2;background:#482d3b}.pill.draft{color:#f2d293;background:#433c32}.site{overflow-wrap:anywhere;font-size:11px;color:#9bafc3}.element{border:1px solid #2b3d51;border-radius:10px;padding:9px;margin:7px 0;background:#142236;transition:border .2s,background .2s;animation:appear .2s}.element:hover{border-color:#4b6d79}.element.mapped{border-left:3px solid #659db2}.element.good{border-left:3px solid #65e4c6}.element.fail{border-left:3px solid #f98e9a}.element-head{display:flex;gap:8px;align-items:center;justify-content:space-between;margin-bottom:7px}.element-title{font-size:12px;font-weight:650}.sub{color:#91a7bd;font-size:10px;margin-top:3px;overflow-wrap:anywhere}.dot{display:inline-block;width:7px;height:7px;background:#65798f;border-radius:50%;margin-right:5px}.good .dot{background:#65e4c6;box-shadow:0 0 9px #65e4c66b;animation:pulse 2s infinite}.fail .dot{background:#ff9da7}.group{border-top:1px solid #2a3c50;padding:7px 0;margin-top:5px}.group code{display:block;font:10px ui-monospace,monospace;color:#9fc6d4;overflow-wrap:anywhere;max-height:32px;overflow:auto;margin:3px 0 5px}.group-top{display:flex;align-items:center;justify-content:space-between;gap:4px;color:#a8bed0;font-size:10px}.result{font-size:10px;color:#73e8ce;overflow-wrap:anywhere;line-height:1.4;margin-top:5px}.result.bad{color:#ffb1b4}.section{border-top:1px solid #2b3d51;padding-top:10px;margin-top:12px}.section h3{font-size:12px;margin-bottom:4px}.link{color:#8edfcf;background:transparent;border:0;padding:4px;font-size:11px}.muted{color:#95a9c1}.busy{display:flex;align-items:center;gap:8px;font-size:11px;color:#9af0dc;margin:8px 0}.spinner{width:13px;height:13px;border-radius:50%;border:2px solid #65e4c644;border-top-color:#65e4c6;animation:spin .7s linear infinite}.busy[hidden]{display:none}.footer{padding:9px 12px;border-top:1px solid #293d50;background:#101b2b;display:flex;justify-content:space-between;font-size:10px;color:#8ca5ba}.hidden{display:none!important}.valid{margin-top:6px;border:1px solid #31495c;border-radius:7px;padding:7px;color:#b4cadb;font-size:11px;overflow-wrap:anywhere}.valid.ok{border-color:#3e8b77}.valid.fail{border-color:#8d4a57}.collapsed .body,.collapsed .footer,.collapsed .operation,.collapsed .setup-action{display:none}.file{display:none}.import-tile{border:1px dashed #3c5269;border-radius:10px;padding:11px;margin-top:8px;display:flex;align-items:center;gap:8px;background:#0e1929}.import-tile .filename{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#aabed2;font-size:11px}.section h3{font-weight:650}.intro-card{padding:12px;border:1px solid #2e4657;border-radius:11px;background:linear-gradient(125deg,#18333c,#142337);margin-bottom:13px}.site-chip{display:inline-flex;align-items:center;gap:6px;color:#a2e3d5;background:#183c36;padding:5px 8px;border-radius:6px;margin-top:9px;font-size:11px;max-width:100%;overflow-wrap:anywhere}.logo img{width:32px;height:32px;display:block}.logo{border:0;background:transparent}.section .wide{margin-top:7px}.btn:active{transform:scale(.97)}.operation{padding:0 12px;flex-shrink:0}.operation:has(.notice:empty):has(.busy[hidden]){display:none}.busy{flex-wrap:wrap}.busy #busyText{flex:1;min-width:100px}.phase-card{padding:10px;border:1px solid #2e4657;background:#132337;border-radius:10px;margin:10px 0}.phase-card h3{font-size:12px;margin-bottom:5px}.phase-row{display:flex;align-items:center;gap:7px;justify-content:space-between}.phase-row select{width:auto;flex:1}.preview{padding:8px;background:#0e1929;border-radius:7px;border:1px solid #30445a;margin-top:6px;max-height:86px;overflow:auto;color:#c5dbe8;font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere}.session-check{display:flex;gap:7px;align-items:center;margin:10px 0}.session-check input{width:15px;height:15px;flex-shrink:0}.session-check label{margin:0}.pill.validating{background:#433c32;color:#f2d293}.actionrow{display:flex;gap:5px;align-items:center;justify-content:space-between;margin:6px 0;color:#c2d5e5}
 html[dir=rtl],html[dir=rtl] body{font-family:Tahoma,"Segoe UI",Arial,sans-serif;text-align:right;line-height:1.65}html[dir=rtl] h2,html[dir=rtl] .eyebrow,html[dir=rtl] header strong{letter-spacing:normal}html[dir=rtl] .dot{margin-right:0;margin-left:5px}html[dir=rtl] .element{border-left:1px solid #2b3d51}html[dir=rtl] .element.mapped{border-right:3px solid #659db2}html[dir=rtl] .element.good{border-right:3px solid #65e4c6}html[dir=rtl] .element.fail{border-right:3px solid #f98e9a}html[dir=rtl] input:not([type=checkbox]),html[dir=rtl] .group code,html[dir=rtl] .site{direction:ltr;unicode-bidi:isolate;text-align:left}html[dir=rtl] .btn{line-height:1.55;white-space:normal}html[dir=rtl] .footer{font-size:10px;gap:6px}.lang-toggle{font-size:10px;font-weight:700}
 @font-face{font-family:Vazirmatn;src:url("fonts/Vazirmatn.woff2") format("woff2");font-weight:100 900;font-display:swap}
 html[dir=rtl],html[dir=rtl] body{font-family:Vazirmatn,Tahoma,sans-serif;font-size:13px;line-height:1.75}html[dir=rtl] button,html[dir=rtl] select{font-family:inherit;font-weight:550}html[dir=rtl] .element-title{font-size:13px;font-weight:650}html[dir=rtl] .sub,html[dir=rtl] .group-top{font-size:11px;line-height:1.7}html[dir=rtl] .notice{font-size:12px;line-height:1.8}html[dir=rtl] h2{font-size:18px;font-weight:650}html[dir=rtl] .btn{font-size:11px;padding:6px 9px}html[dir=rtl] .footer{font-size:10px;font-weight:400}.scope-warning{border-inline-start:3px solid #e6bd77!important}.test-result{padding:9px 10px;margin-top:8px;border:1px solid #345266;border-radius:8px;background:#0d1928;font-size:11px;line-height:1.65}.test-result strong{font-weight:650;display:block}.test-result p{font-size:11px;margin:4px 0}.ok-result strong{color:#74dfc4}.scope-result{border-color:#9c7948}.scope-result strong{color:#f2d293}.fail-result{border-color:#975763}.fail-result strong{color:#ffb5bd}.scope-button{margin-top:5px;width:100%;border-color:#9c7948}.group-scope{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0;font-size:11px;color:#a8bed0}.group-scope select{width:125px;height:29px;font-size:11px}.selector-details{font-size:11px;color:#9eb6c8;margin:7px 0}.selector-details summary{cursor:pointer}.selector-details code{white-space:pre-wrap;max-height:100px!important;direction:ltr;text-align:left}.phase-summary{margin:5px 0;color:#9cd8cd}.footer-local:before{content:"● ";color:#75d8c0}
 .workspace-nav{padding:10px;border:1px solid #344d60;border-radius:10px;background:#142337;margin-bottom:8px}.workspace-nav .row{margin-top:8px}.workspace-nav .row .btn{flex:1;white-space:normal}.preset-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:9px 0}.preset-card{min-width:0}.preset-card .btn{white-space:normal;overflow-wrap:anywhere;line-height:1.4}.preset-card summary{cursor:pointer;overflow-wrap:anywhere}.preset-card .row .btn{width:auto;flex:1 1 105px;min-width:0}.preset-card .row{align-items:stretch}.preset-card input{min-width:0}.footer{flex-shrink:0;gap:8px}.reasoning-fields{display:grid;gap:7px;min-width:0}.reasoning-status{font-size:11px;color:#8cebd3}.preset-card{padding:9px;border:1px solid #344d60;background:#142337;border-radius:9px;display:flex;flex-direction:column;gap:5px}.preset-card strong{font-size:12px}.preset-card .btn{width:100%}.preset-code{display:block;direction:ltr;text-align:left;background:#0d1928;border:1px solid #344d60;border-radius:7px;padding:8px;margin:5px 0 15px;font-size:11px;overflow-wrap:anywhere}
 .studio-menu{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin:12px 0}.studio-menu .btn{white-space:normal;min-height:36px;font-size:10px}.studio-menu .active{border-color:#65e4c6;background:#21443f;color:#95f2d9}.rule-panel{padding:12px;border:1px solid #30445a;border-radius:11px;background:#142236;margin:9px 0}.rule-panel h3{margin-bottom:6px}.rule-panel input:not([type=checkbox]),.rule-panel select{width:100%;margin:5px 0}.rule-heading{display:flex;align-items:center;gap:6px;min-width:0}.rule-heading>input,.rule-heading>select,.rule-heading>b,.rule-heading>span:not(.rule-number){flex:1;min-width:0}.rule-number{display:grid;place-items:center;flex-shrink:0;width:24px;height:24px;background:#213a49;border-radius:6px;color:#8ee4d0}.rule-group{border:1px solid #426075;border-radius:9px;padding:8px;margin:9px 0}.rule-condition{border-inline-start:2px solid #597d90;border-radius:5px;background:#0f1b2b;padding:7px;margin:7px 0}.rule-toggle{display:flex!important;align-items:center;gap:7px;margin:7px 0;font-size:11px}.rule-toggle input{width:15px;height:15px;accent-color:#65e4c6;flex-shrink:0}.danger-link{color:#f8a6ad;border-color:#704852}.mapping-delete{display:flex;justify-content:flex-end;margin-top:8px}.rule-order{font-size:11px;color:#a9c2d4;margin:8px 0}.permission-state{margin:10px 0;color:#83dfc8}.rule-panel .row{flex-wrap:wrap}
 .studio-menu{grid-template-columns:repeat(2,minmax(0,1fr));position:sticky;top:0;z-index:2;background:#111e2e;padding:5px 0}.account-card{border:1px solid #344d60;padding:11px;margin:8px 0;border-radius:10px;background:#0f1b2b}.account-card.current{border-color:#65e4c6}.account-heading{display:flex;align-items:center;gap:10px}.account-avatar{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:#20443e;color:#92ead5;font-weight:700;flex-shrink:0}.account-name{min-width:0;display:flex;flex-direction:column;gap:3px;overflow-wrap:anywhere}.account-name small{font-size:10px;color:#a6b9ca}.account-buttons{display:flex;flex-wrap:wrap;gap:5px;margin-top:9px}.account-new{padding-top:10px;margin-top:12px;border-top:1px solid #344d60}.rule-card .rule-heading>b{overflow-wrap:anywhere}.rule-state{font-size:10px;color:#9eb8ca;flex:0!important;white-space:nowrap}.rule-summary{background:#0d1928;border-radius:8px;padding:8px;margin-top:8px}.summary-line{display:flex;gap:8px;align-items:flex-start;font-size:11px;margin:4px 0}.summary-label{font-size:10px;color:#88daca;font-weight:700;min-width:32px;direction:ltr}.summary-text{min-width:0;overflow-wrap:anywhere;line-height:1.6}.rule-edit{border-top:1px solid #344d60;margin-top:12px;padding-top:8px}.rule-section-title{display:block;color:#a7e4d7;font-weight:650;margin-top:14px}.rule-panel .rule-heading input{margin:0}.rule-panel .rule-group{background:#102031}.rule-panel .rule-condition{background:#0d1928}
 .detection-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:6px 0}.detection-row select{flex:1;min-width:100px;height:29px;font-size:11px}.detection-row .btn{font-size:10px}
 .fold{border:1px solid #344d60;border-radius:10px;margin:9px 0;padding:0 10px;background:#142236}.fold>summary{cursor:pointer;padding:11px 0;font-weight:650;font-size:12px;color:#d4e4f1}.fold[open]>summary{color:#8cebd3}.fold .phase-card,.fold .section{margin-top:0}.element .fold{margin:6px 0;padding:0 8px;background:transparent}.element .fold>summary{padding:7px 0;font-size:11px}.step-guide{margin:7px 0;color:#8cebd3;font-weight:650}.btn:focus-visible,summary:focus-visible,button:focus-visible{outline:2px solid #65e4c6;outline-offset:2px}.studio-menu .btn{min-height:40px;font-size:11px}.element-head{gap:8px}.btn{min-height:32px}.row{flex-wrap:wrap}
 .rule-overview{padding:13px;border-radius:12px;background:#142236}.rule-panel-title{display:flex;align-items:flex-start;gap:10px;margin-bottom:12px}.rule-panel-title h2{font-size:15px;letter-spacing:0;margin:0 0 4px;line-height:1.35}.rule-panel-title p{font-size:11px}.rule-panel-icon{width:32px;height:32px;flex-shrink:0;border:1px solid #416b68;border-radius:9px;display:grid;place-items:center;background:#193b3a;color:#87e8d1;font-size:19px;font-weight:650}.fatal-icon{background:#3a2837;border-color:#78505f;color:#ffc2cb}.rule-stat-row,.rule-template-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:9px 0}.rule-stat{background:#0d1928;border:1px solid #30445a;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:2px}.rule-stat strong{font-size:18px;color:#dcf4ef}.rule-stat span{font-size:10px;color:#a6bace}.rule-template-grid .btn{min-height:38px;white-space:normal}.health-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px}.health-fields label:first-child{grid-column:1/-1}.health-fields label{margin:0}.health-fields input,.health-fields select{margin:4px 0!important}.indicator-card{border:1px solid #354c61;border-radius:9px;padding:9px;margin:8px 0;background:#0f1b2b}.indicator-symbol{width:23px;height:23px;flex-shrink:0;display:grid;place-items:center;border:1px solid #416b68;border-radius:6px;color:#87e8d1;background:#183331;font-weight:700}.fatal-panel .indicator-symbol{border-color:#78505f;color:#ffc2cb;background:#3a2837}.indicator-card .rule-heading input{margin:0!important}.indicator-card .row .btn{flex:1}.rules-empty{border:1px dashed #344a61;border-radius:8px;padding:10px;text-align:center;color:#97acbf;margin:8px 0}.rule-warning{color:#f2d293;background:#393224;border-inline-start:3px solid #c09a54;padding:8px;border-radius:5px;margin:8px 0}.health-result{border:1px solid #3b5860;border-radius:8px;padding:9px;margin-top:8px}.health-good{border-color:#3e8b77}.health-attention{border-color:#926f51}.simple-condition-group{margin:8px 0}.simple-condition-group .rule-condition{border-inline-start:2px solid #52758a}.rule-edit+.rule-section-title{margin-top:12px}.rule-panel .summary-label{min-width:36px}
 
 .workspace-nav{padding:10px;margin-bottom:12px}.workspace-nav label{margin-top:5px}
 .profile-caption{font-size:11px;color:#a6bbce;overflow-wrap:anywhere;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
 .profile-caption strong{color:#d5e5f1;font-weight:650}.workspace-nav .fold{margin:8px 0 0;background:#0f1b2b}.workspace-nav .fold>summary{padding:8px 0;font-size:11px}
 .workspace-nav .row .btn{flex:1 1 95px}.model-select-row{display:flex;gap:6px;align-items:center}.model-select-row select{flex:1;min-width:0}.model-select-row .btn{flex-shrink:0}
 .setup-flow{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin:9px 0 14px}
 .setup-flow .setup-status{border:1px solid #344a61;border-radius:7px;background:#18283b;color:#d4e4f1;padding:7px;min-height:54px;display:flex;flex-direction:column;justify-content:center;line-height:1.35;font-size:11px;gap:2px}
 .setup-check .btn{min-height:28px}.valid .btn{display:block;margin-top:6px;max-width:100%;white-space:normal}
 .setup-flow .btn{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;min-height:54px;gap:2px;white-space:normal;text-align:start;padding:7px;line-height:1.35}
 .setup-flow .active{border-color:#65e4c6;background:#21443f;color:#b9f4e3}.setup-flow small{font-size:10px;color:#9eb5c8;font-weight:500}.setup-flow .complete small{color:#8ce4bb}
 .setup-flow .validate-tab{border-color:#43ad76;color:#a8eac2}.setup-flow .validate-tab.active{background:#185037;border-color:#76df9d}
 .setup-action{flex-shrink:0;display:grid;gap:6px;padding:10px 14px;border-top:1px solid #344d60;background:#142337}.setup-action[hidden]{display:none}.setup-action .btn{width:100%;margin:0;min-height:38px;white-space:normal}.setup-action p{font-size:11px}
 .btn.success{background:#38c879;color:#082b18;border-color:#38c879;font-weight:750}.btn.success:not(:disabled):hover{background:#78e6a3;color:#082b18;border-color:#78e6a3}
 .setup-card{padding:12px;border:1px solid #344d60;background:#142337;border-radius:10px;margin:9px 0}.setup-card h3{margin-bottom:5px}.setup-card .row{margin-top:8px}
 .advanced-nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;padding-bottom:9px}.advanced-nav .btn{white-space:normal;min-height:34px}.advanced-nav .active{border-color:#65e4c6;color:#95f2d9;background:#21443f}
 .setup-check{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:7px 0;border-bottom:1px solid #293d50;font-size:12px}.setup-check:last-child{border-bottom:0}.setup-check .done{color:#88e6b4}.setup-check .missing{color:#e6c691}
 .scope-explain{margin:8px 0;padding:9px;border-inline-start:3px solid #d5ad66;background:#302d28;border-radius:6px;color:#f0d7aa;font-size:11px}
 .field-help{margin:5px 0 8px;font-size:11px}.setup-model-id{font:11px ui-monospace,monospace;color:#a9c5d3;overflow-wrap:anywhere;direction:ltr;unicode-bidi:isolate}
 @keyframes appear{from{opacity:0;transform:translateY(7px) scale(.99)}to{opacity:1;transform:translateY(0) scale(1)}}@keyframes pulse{50%{opacity:.5}}@keyframes spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
 `;
 root.append(style);
 const panel=document.createElement("section");panel.className="panel";
 panel.innerHTML='<header><div class="brand"><div class="logo"><img src="icons/icon48.png" alt=""></div><div><strong>WebBridge Studio</strong><small>On-page model builder</small></div></div><div class="head-actions"><button class="icon lang-toggle" id="language" title="Language">فا</button><button class="icon" id="min" title="Minimize">−</button><button class="icon" id="close" title="Close">×</button></div></header><div id="operation" class="operation"><div id="busy" class="busy" hidden><span class="spinner"></span><span id="busyText"></span><button id="cancelValidation" class="btn" hidden>Cancel</button></div><div id="notice" class="notice" role="status"></div></div><div class="body"><div id="view"></div></div><div id="setupAction" class="setup-action" hidden></div><div class="footer"><span><span class="footer-local">Browser-local studio</span></span><span>Changes sync to server</span></div>';
 root.append(panel);staticMarkup(panel);
 const $=id=>document.getElementById(id);
 $("language").textContent=WB_I18N.lang==="fa"?"EN":"فا";$("language").onclick=async()=>{if(busy)return;await toggle();location.reload()};
 const roles=[["input",t("Message input"),true],["send",t("Send button"),true],["response",t("Assistant response"),true],["reasoning",t("Visible reasoning"),false],["stop",t("Stop generation"),false],["completion",t("Completion indicator"),false],["new_chat",t("New chat"),false],["private_chat",t("Private chat"),false],["private_indicator",t("Private mode indicator"),false]];
 const tr=(en,fa)=>WB_I18N.lang==="fa"?fa:en;
 const expandedSections=new Set();
 function fold(title,key,content){const d=el("details","fold");d.open=expandedSections.has(key);d.append(el("summary","",t(title)),content);d.addEventListener("toggle",()=>{if(d.open)expandedSections.add(key);else expandedSections.delete(key)});return d}
 let indicatorTarget="",indicatorDraft=null;
 let selectedVariant="",modelPage="overview",newVariantName="",policyData=null,firstModelName="",scrollToStart=false;
 let activeMenu="mapping",ruleDraft=null,recoveryAllowed=false,accountState=null,accountName="",editingRule=null;
 let healthCheckResult=null;const advancedRules=new WeakSet();
 let model=null,models=[],busy=false,results={},openGroups=new Set(),draftName="",actionName="",actionValue="",importFile=null;
 let lastPhasePoll=0,lastModelPoll=0,currentURL=pageURL.href,capturePhase="auto",polling=false,sessionDraft=null,validationRequest=false,livePhase=null;
 function phaseText(phase){return t(phase==="home"?"Home":phase==="chat"?"In chat":"Any page")}
 function currentPhase(){
   if(livePhase)return livePhase;
   const home=model?.session?.home_url||pageURL.origin;
   try{return new URL(currentURL).pathname.replace(/\/$/,"")===new URL(home).pathname.replace(/\/$/,"")?"home":"chat"}catch{return "any"}
 }
 function currentElements(){return {...(model?.elements||{}),...(modelPage!=="shared"&&model?.variants?.[selectedVariant]?.elements||{})}}
 function config(){return (modelPage!=="shared"&&model?.variants?.[selectedVariant]?.session)||model?.session||{home_url:pageURL.origin+"/",strategy:"current",fresh_each_request:false,quiet_seconds:6,strict_completion:false}}

 const send=frameSend;
 function stageText(label){if(label.startsWith("Waiting for "))return t("Waiting for ")+label.slice(12);if(label.startsWith("Capture "))return t("Capture ")+t(label.slice(8));if(label.startsWith("Testing "))return t("Testing ")+t(label.slice(8));return t(label)}

 function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
 function btn(text,fn,cls="btn"){const e=el("button",cls,text);e.type="button";e.disabled=busy;e.addEventListener("click",fn);return e}
 function note(text="",bad=false){$("notice").textContent=error(text);$("notice").className="notice"+(bad?" bad":"")}
 function validationTarget(m=model){return selectedVariant&&modelPage!=="shared"?m?.variants?.[selectedVariant]:m}
 function progress(label){busy=!!label;$("language").disabled=busy;$("busy").hidden=!busy;$("busyText").textContent=stageText(label||"");$("cancelValidation").hidden=!(validationTarget()?.status==="validating"||label?.includes("Validating"));render()}
 $("cancelValidation").onclick=async()=>{try{await send("cancel_validation",{name:model.name});note(t("Cancellation requested. The website may still be generating."))}catch(e){note(e.message,true)}};
 async function poll(){
   if(polling)return;polling=true;
   try{
     const page=await send("current_page");if(page.url!==currentURL){currentURL=page.url;livePhase=null;results={};if(!busy){note(t("Page changed. Check the mapping for this view."));try{livePhase=await send("local_phase",{session:config(),elements:currentElements()})}catch{}render()}}
     if(model&&!busy&&!page.busy&&Date.now()-lastPhasePoll>2500){
       lastPhasePoll=Date.now();
       try{const phase=await send("local_phase",{session:config(),elements:model.elements});if(phase!==livePhase){livePhase=phase;const label=panel.querySelector(".phase-summary");if(label)label.textContent=t("Current page")+": "+phaseText(phase)}}catch{}
     }
     if(model&&!busy&&Date.now()-lastModelPoll>5000){
       lastModelPoll=Date.now();const list=await send("list"),fresh=list.find(x=>x.name===model.name);
       if(!fresh){model=null;models=list;results={};sessionDraft=null;note(t("Model not found"));render()}
       else if(!busy&&(fresh.version!==model.version||JSON.stringify(fresh.variants||{})!==JSON.stringify(model.variants||{})||fresh.status!==model.status||fresh.availability!==model.availability)){model=fresh;ruleDraft=null;healthCheckResult=null;results={};sessionDraft=null;note(t("Model changed. Reload the studio."));render()}
     }
     if(model&&(validationTarget()?.status==="validating"||(!$("cancelValidation").hidden))){
       const fresh=(await send("list")).find(x=>x.name===model.name);
       if(fresh){if(validationRequest){const target=validationTarget(fresh);if(target?.status==="validating"){$("busyText").textContent=stageText(target.validation_stage||"Validating…");$("cancelValidation").hidden=false}return}model=fresh;const target=validationTarget(fresh);if(target?.status==="validating"){$("busy").hidden=false;$("busyText").textContent=stageText(target.validation_stage||"Validating…");$("cancelValidation").hidden=false}
         else if(!validationRequest){progress("");note(target?.status==="ready"?t("Model ready for API calls"):t("Validation stopped. Review the results."),target?.status!=="ready")}}
     }
   }catch(e){if(validationTarget()?.status==="validating")note(t("Connection interrupted: ")+e.message,true)}finally{polling=false}
 }
 setInterval(poll,1500);
 chrome.storage.onChanged.addListener((changes,area)=>{if(area==="local"&&changes.wb_language&&!busy&&changes.wb_language.newValue!==WB_I18N.lang)location.reload()});
 async function run(label,fn){if(busy)return;note();progress(label);try{await fn()}catch(e){note(error(e.message||String(e)),true)}finally{if(validationTarget()?.status==="validating")progress(validationTarget()?.validation_stage||"Validating…");else progress("")}}
 function heading(title,desc){const d=el("div");d.append(el("h2","",title),el("p","",desc));return d}
 function go(page){modelPage=page;indicatorDraft=null;sessionDraft=null;policyData=null;results={};scrollToStart=true;render()}
 function readyVariant(v){return v?.status==="ready"&&v.validated_version===model?.version&&(v.validated_revision||0)===(v.revision||0)}
 function requiredCount(){return ["input","send","response"].filter(k=>currentElements()[k]).length}
 function setupFlow(connected,count,ready){
   const flow=el("nav","setup-flow");flow.setAttribute("aria-label",tr("Model setup progress","پیشرفت راه‌اندازی مدل"));
   const steps=[
     ["overview",tr("1. Connect","۱. اتصال"),connected?tr("Website profile connected","پروفایل سایت متصل است"):tr("Allow in the extension if asked","اگر افزونه درخواست کرد، به سایت اجازه دهید"),connected],
     ["elements",tr("2. Map controls","۲. انتخاب المان‌ها"),count+"/3 "+tr("captured","ثبت شده"),count===3],
     ["validation",tr("3. Validate","۳. اعتبارسنجی"),ready?tr("Passed","موفق"):count===3?tr("Run website test","اجرای تست سایت"):tr("After capture","پس از انتخاب"),ready],
     [null,tr("4. Use in API","۴. استفاده در API"),ready?tr("Model ID is available","شناسه مدل آماده است"):tr("Activates after validation","پس از اعتبارسنجی فعال می‌شود"),ready]
   ];
   const canNavigate=connected&&!!selectedVariant&&modelPage!=="create";
   for(const [key,label,sub,done] of steps){
     const current=canNavigate?modelPage===key:key==="overview";
     const classes=(current?"active ":"")+(done?"complete ":"")+(key==="validation"?"validate-tab":"");
     const item=canNavigate&&key?btn("",()=>go(key),"btn "+classes):el("div","setup-status "+classes);
     item.append(el("strong","",label),el("small","",sub));
     if(current)item.setAttribute("aria-current","step");
     flow.append(item);
   }
   return flow;
 }
 function actionableValidationRole(message){
   const detail=typeof message==="string"?message.trim():"";
   if(/^(?:Input not found before insertion|Input not found on current page)(?:[.!]|$)/i.test(detail))return "input";
   if(/^(?:Send control not found or disabled on current page|Send button disabled)(?:[.!:]|$)/i.test(detail))return "send";
   return null;
 }
 function captureVariantRole(role,manual=role!=="response"){
   const label=roles.find(r=>r[0]===role)?.[1]||role,id=selectedVariant;
   return run(t("Capture ")+label,async()=>{
     const locator=await tools.capture(role,manual,currentElements());
     model=await send("variant_element",{name:model.name,version:model.version,variant:id,variant_revision:model.variants[id].revision||0,role,locator});
     note(tr("Element saved","المان ذخیره شد"));
   });
 }
 function selectInitialVariant(){
   const ids=Object.keys(model?.variants||{});
   if(!selectedVariant&&ids.length===1){selectedVariant=ids[0];modelPage=requiredCount()===3?"overview":"elements"}
 }
 async function refresh(){models=await send("list");if(model){model=models.find(x=>x.name===model.name)||null}else{model=models.find(x=>x.attached)||null}if(model){selectInitialVariant();try{livePhase=await send("local_phase",{session:config(),elements:currentElements()})}catch{}}if(validationTarget()?.status==="validating"){busy=true;$("busy").hidden=false;$("busyText").textContent=stageText(validationTarget()?.validation_stage||"Validating…");$("cancelValidation").hidden=false}render()}
 async function setModel(m){selectedVariant="";modelPage="overview";model=m;indicatorTarget="";indicatorDraft=null;ruleDraft=null;healthCheckResult=null;editingRule=null;activeMenu="mapping";results={};sessionDraft=null;openGroups.clear();scrollToStart=true;await refresh()}
 function validId(value){return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value)}
 function suggestedProfile(){return pageURL.hostname.replace(/^www\./i,"").replace(/[^a-zA-Z0-9_.-]/g,"-").replace(/^[^a-zA-Z0-9]+/,"").slice(0,80)||"website"}
 async function createVariant(id,record=false){
   if(!validId(id))throw Error(tr("Use letters, numbers, dots, underscores or hyphens; start with a letter or number.","از حروف لاتین، اعداد، نقطه، خط تیره یا زیرخط استفاده کنید؛ ابتدا حرف یا عدد باشد."));
   if(model.variants?.[id])throw Error(tr("Model already exists","مدل از قبل وجود دارد"));
   const steps=record?await tools.record(true):[];
   model=await send("variant_save",{name:model.name,version:model.version,variant:id,activation_mode:record?"workflow":"default",steps});
   selectedVariant=id;newVariantName="";go("elements");
   note(tr("Model created. Capture the three required elements.","مدل ساخته شد. سه المان ضروری را انتخاب کنید."));
 }
 async function validateSelected(){
   if(busy||requiredCount()!==3||!selectedVariant)return;
   if(!confirm(t("Send a validation message to this website?")))return;
   const id=selectedVariant;go("validation");
   await run(t("Validating…"),async()=>{validationRequest=true;try{
     model=await send("variant_validate",{name:model.name,version:model.version,variant:id,variant_revision:model.variants[id].revision||0});
     const result=model.variants[id],ready=readyVariant(result);
     note(ready?t("Model ready for API calls"):result.validation?.at(-1)?.error||t("Validation failed. Review results."),!ready);
   }finally{validationRequest=false}});
 }
 async function saveElement(role,loc){model=await send("element",{name:model.name,version:model.version,role,locator:loc});results={...results,[role]:null};note(t("Saved to server"))}
 async function pick(role,hint=false,manual=false){
   await run(hint?"Capture alternative element…":"Capture "+role+"…",async()=>{
    if(tools.busy())throw Error(t("Browser operation in progress"));
    host.style.display="none";let selected;
    try{selected=await tools.capture(role,manual)}finally{host.style.display="block"}
    const loc=hint?structuredClone(model.elements[role]):{...selected,detection:model.elements[role]?.detection||"strict",hints:[]};
    if(hint){loc.hints=loc.hints||[];if(loc.hints.length>=8)throw Error(t("Maximum eight hints per element"));if(loc.hints.some(h=>JSON.stringify(h.selectors)===JSON.stringify(selected.selectors)&&((h.phase||"any")===selected.phase))||(JSON.stringify(loc.selectors)===JSON.stringify(selected.selectors)&&(loc.phase||"any")===selected.phase))throw Error(t("This element is already captured"));loc.hints.push({selectors:selected.selectors,tag:selected.tag,phase:selected.phase,expected_text:selected.expected_text||null,signature:selected.signature||null,custom_control:!!selected.custom_control,...(selected.response_pattern?{response_pattern:selected.response_pattern}:{})})}
    else if(model.elements[role]?.hints)loc.hints=model.elements[role].hints;
    await saveElement(role,loc);openGroups.add(role);
    try{results[role]={...await tools.testLocator(loc,hint?loc.hints.length:null),ok:true}}catch(e){results[role]={ok:false,error:e.message}}
   })
 }
 async function test(role,index=null){if(busy)return;try{const r=await tools.testLocator(model.elements[role],index);results[role]={...r,ok:true};note(statusText({...r,ok:true}),false)}catch(e){results[role]={ok:false,error:e.message};note(e.message,true)}render()}
 async function changeHint(role,index,operation){await run(t("Saving hints…"),async()=>{const loc=structuredClone(model.elements[role]);if(operation==="remove")loc.hints.splice(index-1,1);else if(operation==="up"&&index>1)[loc.hints[index-2],loc.hints[index-1]]=[loc.hints[index-1],loc.hints[index-2]];else if(operation==="primary"){const h=loc.hints[index-1];loc.hints[index-1]={selectors:loc.selectors,tag:loc.tag,phase:loc.phase||"any",expected_text:loc.expected_text||null,signature:loc.signature||null,custom_control:!!loc.custom_control,...(loc.response_pattern?{response_pattern:loc.response_pattern}:{})};if(h.response_pattern)loc.response_pattern=h.response_pattern;else delete loc.response_pattern;loc.selectors=h.selectors;loc.tag=h.tag;loc.phase=h.phase||"any";loc.expected_text=h.expected_text||null;loc.signature=h.signature||null;loc.custom_control=!!h.custom_control}await saveElement(role,loc)})}
 async function setScope(role,index,phase){
   await run(t("Saving settings…"),async()=>{
     const loc=structuredClone(model.elements[role]),group=index?loc.hints[index-1]:loc;
     group.phase=phase;await saveElement(role,loc);
     try{results[role]={...await tools.testLocator(loc,index),ok:true}}catch(e){results[role]={ok:false,error:e.message}}
     note(t("Scope updated"));
   })
 }
 function statusText(r){
   if(!r.ok)return error(r.error);
   if(r.scopeMismatch)return t("Found outside saved scope");
   return t("Element found")+(r.disabled?" · "+t("Control disabled"):"");
 }
 function showResult(role,res,card){
   const box=el("div","test-result"+(!res.ok?" fail-result":res.scopeMismatch?" scope-result":" ok-result"));
   box.append(el("strong","",statusText(res)));
   if(res.ok){
     box.append(el("p","",t("Current page")+": "+phaseText(res.currentPhase||"any")+" · "+t("Saved scope")+": "+phaseText(res.phase||"any")));
     if(res.scopeMismatch){box.append(el("p","",t("This element exists here, but the saved scope excludes this page. Enable it on both pages if it is the same control.")),btn(t("Use on all pages"),()=>setScope(role,res.index,"any"),"btn scope-button"))}
     if(res.adaptive)box.append(el("p","",t("Adaptive match")+" · "+t("Match score")+": "+res.confidence+"/100"));
     else if(res.relaxed)box.append(el("p","",t("Matched stable attribute after element type changed")));
     if(res.preview)box.append(el("div","preview",res.preview));
   }
   card.append(box);
 }
 function formatNum(n){return WB_I18N.lang==="fa"?Number(n).toLocaleString("fa-IR"):String(n)}
 function ruleSelect(items,value,change){
   const select=el("select");for(const [id,label] of items)select.append(new Option(t(label),id));select.value=value;select.disabled=busy;select.onchange=()=>change(select.value);return select;
 }
 function ruleInput(value,placeholder,change,type="text"){
   const input=el("input");input.type=type;input.value=String(value??"");input.placeholder=t(placeholder);input.disabled=busy;if(type==="number"){input.min=1;input.max=90}input.oninput=()=>change(type==="number"?Number(input.value):input.value);return input;
 }
 function toggleRow(label,value,change){const row=el("label","rule-toggle"),input=el("input");input.type="checkbox";input.checked=!!value;input.disabled=busy;input.onchange=()=>change(input.checked);row.append(input,el("span","",t(label)));return row}
 const conditionKinds=[["exists","Element visible"],["missing","Element absent or hidden"],["no_response","No response after seconds"],["send_failed","Send failed"],["workflow_failed","Workflow failed"],["response_failed","Response failed"],["generating","Website generating"],["response_received","Response received"]];
 const actionKinds=[["reload","Reload current page"],["home","Return to Home URL"],["clear_site_data","Clear cookies and site data"],["stop","Stop generation"],["error","Return custom error"]];
 const newCondition=()=>({kind:"no_response",selector:"",seconds:6,negate:false});
 function renderRecoverySettings(view){
   const card=el("div","rule-panel");card.append(el("h3","",t("Site recovery permission")),el("p","permission-state",t(model.recovery_data_allowed===false?"Disabled in dashboard":recoveryAllowed?"Permission enabled":"Browser permission not granted")),el("p","",t("This permission is enabled by default and managed from the web dashboard. Deletion only happens when a configured rule requests it.")));
   view.append(card);
 }
 async function refreshAccounts(){accountState=await send("accounts",{action:"list"})}
 async function changeAccount(action,id,name){
   if(busy)return;
   await run(t("Saving settings…"),async()=>{
     accountState=await send("accounts",{action,id,name});
     if(action==="new"||action==="switch"){note(t("Account changed. The website is reloading."));return}
     if(action==="new"||action==="rename")accountName="";
     note(t("Saved locally"));
   })
 }
 function renderAccounts(view){
   const box=el("div","rule-panel accounts-panel");
   box.append(el("h3","",t("Website accounts")),el("p","",t("Save and switch sessions in this browser. Only one account is active at a time. Cookies and web storage stay on this device.")));
   if(!accountState){box.append(btn(t("Refresh"),async()=>{try{await refreshAccounts();render()}catch(e){note(e.message,true)}}));view.append(box);return}
   for(const a of accountState.accounts){
     const active=a.id===accountState.active,def=a.id===accountState.defaultId;
     const card=el("div","account-card"+(active?" current":"")),row=el("div","account-heading");
     const avatar=el("span","account-avatar",a.name.slice(0,1).toUpperCase()),identity=el("div","account-name");
     identity.append(el("strong","",a.id==="default"&&a.name==="Default"?t("Default account"):a.name),el("small","",t(active?"Active account":a.saved?"Saved session":"No saved session")+(def?" · "+t("Default account"):"")));
     row.append(avatar,identity);card.append(row);
     const controls=el("div","account-buttons");
     if(active)controls.append(btn(t("Save current session"),()=>changeAccount("save",a.id),"btn primary"));
     else{
       controls.append(btn(t("Switch account"),()=>{if(confirm(t("Save the current session and switch to this account? Other tabs of this site must be closed.")))void changeAccount("switch",a.id)},"btn primary"));
       controls.append(btn(t("Delete"),()=>{if(confirm(t("Delete this saved account session?")))void changeAccount("delete",a.id)},"btn danger-link"));
     }
     if(!def)controls.append(btn(t("Set as default"),()=>changeAccount("default",a.id)));
     controls.append(btn(t("Rename"),()=>{const name=prompt(t("Account name"),a.name);if(name?.trim())void changeAccount("rename",a.id,name.trim())}));
     card.append(controls);box.append(card);
   }
   const form=el("div","account-new");form.append(el("h3","",t("Add account")),el("p","sub",t("Save the current account and open an empty session. Sign in to the new account, then save its session.")));
   const input=ruleInput(accountName,"Account name",v=>accountName=v);form.append(input,btn(t("Add account"),()=>{if(!accountName.trim())return note(t("Enter a unique account name"),true);if(confirm(t("Save the current session and clear the live cookies and web storage to add another account?")))void changeAccount("new",null,accountName.trim())},"btn primary wide"));
   box.append(form,el("p","sub",t("Account switching covers cookies, localStorage and sessionStorage, not IndexedDB or other browser stores. Some websites may require signing in again.")));view.append(box);
 }
 function describeRule(rule){
   const describe=c=>(c.negate?"NOT ":"")+t(conditionKinds.find(x=>x[0]===c.kind)?.[1]||c.kind)+(c.kind==="no_response"?" ("+c.seconds+" "+t("seconds short")+")":["exists","missing"].includes(c.kind)?" ("+(c.selector||"…")+")":"");
   return rule.groups.map(g=>(g.negate?"NOT ":"")+"("+g.conditions.map(describe).join(" "+g.operator.toUpperCase()+" ")+")").join(" "+rule.operator.toUpperCase()+" ");
 }
 function captureRuleSelector(){
   return tools.capture("condition",true).then(loc=>{
     const selector=loc.selectors.find(x=>/^(?:#|[a-z][a-z0-9-]*\[(?:data-testid|data-test|aria-label|id)=)/i.test(x))||loc.selectors.find(x=>!x.startsWith("body > "))||loc.selectors[0];
     if(!selector)throw Error("Missing locator");return selector;
   });
 }
 async function captureDynamicIndicator(){
   const loc=await tools.capture("condition",true);
   const selector=loc.selectors.find(x=>/data-testid|data-test|aria-label/.test(x))||loc.selectors[0];
   if(!selector)throw Error("Missing locator");
   return {selector,text:loc.indicator_text||null};
 }
 function testDynamicIndicator(item){
   return run(t("Testing element…"),async()=>{
     const key=item.text?"wb-text:"+JSON.stringify(item.text):item.selector;
     const snap=await send("local_rule_snapshot",{elements:model.elements,session:config(),observation_selectors:[key]});
     const state=snap.selectorStates?.[key];note(state===true?t("Element found"):state===false?t("Element absent or hidden"):t("Invalid selector"),state!==true);
   });
 }
 function testRuleSelector(selector){
   return run(t("Testing element…"),async()=>{
     if(!selector.trim())throw Error(t("Capture an element first"));
     const snap=await send("local_rule_snapshot",{elements:model.elements,session:config(),fallback:{enabled:true,rules:[],fatal_indicators:[{name:"test",selector,error:"test"}]}});
     const state=snap.selectorStates?.[selector];note(state===true?t("Element found"):state===false?t("Element absent or hidden"):t("Invalid selector"),state!==true);
   });
 }
 function renderIndicatorList(card,items,fatal){
   if(!items.length)card.append(el("p","rules-empty",t(fatal?"No definitive error indicators yet.":"No additional required elements.")));
   items.forEach((item,index)=>{
     const row=el("div","indicator-card");
     const head=el("div","rule-heading");const name=ruleInput(item.name,"Indicator name",v=>item.name=v);name.maxLength=80;name.setAttribute("aria-label",t("Indicator name"));
     head.append(el("span","indicator-symbol",fatal?"!":"✓"),name,btn(t("Delete"),()=>{items.splice(index,1);render()},"btn danger-link"));row.append(head);
     const selector=ruleInput(item.selector,"CSS selector",v=>item.selector=v);selector.dir="ltr";selector.maxLength=1000;selector.setAttribute("aria-label",t("CSS selector"));row.append(selector);
     const actions=el("div","row");actions.append(btn(t("Recapture"),()=>run(t("Capture alternative element…"),async()=>{item.selector=await captureRuleSelector();note(t("Element found"))})),btn(t("Test element"),()=>testRuleSelector(item.selector)));row.append(actions);
     if(fatal){const errorInput=ruleInput(item.error,"Error returned to API",v=>item.error=v);errorInput.maxLength=300;row.append(el("label","",t("Error returned to API")),errorInput)}
     card.append(row);
   });
   const add=btn(t(fatal?"Capture error indicator":"Capture required element"),()=>run(t("Capture alternative element…"),async()=>{
     const selector=await captureRuleSelector();if(items.some(x=>x.selector===selector))throw Error(t("This element is already captured"));
     items.push({name:t(fatal?"Error indicator":"Required element")+" "+(items.length+1),selector,...(fatal?{error:t("Website error indicator detected")}:{})});note(t("Element found"));
   }),"btn primary wide");add.disabled=busy||items.length>=(fatal?20:12);card.append(add);
 }
 function healthNumber(value,min,max,placeholder,change){
   const input=el("input");input.type="number";input.min=min;input.max=max;input.step=1;input.placeholder=t(placeholder);input.value=value??"";input.disabled=busy;input.oninput=()=>change(input.value===""?null:Number(input.value));return input;
 }
 function renderHealthRules(view){
   const h=ruleDraft.site_health;
   const card=el("section","rule-panel rule-overview health-check-panel");
   const title=el("div","rule-panel-title");title.append(el("span","rule-panel-icon","◉"),heading(t("Periodic site health"),t("Open a fresh background tab and wait for required elements. No message is sent.")));card.append(title);
   const fields=el("div","health-fields");
   const mode=el("label","");mode.append(el("span","",t("Health check mode")),ruleSelect([["inherit","Use global setting"],["on","Enabled"],["off","Disabled"]],h.enabled==null?"inherit":h.enabled?"on":"off",v=>h.enabled=v==="inherit"?null:v==="on"));fields.append(mode);
   const interval=el("label","");interval.append(el("span","",t("Check interval (seconds)")),healthNumber(h.interval_seconds,30,86400,"Global default: 300",v=>h.interval_seconds=v));fields.append(interval);
   const timeout=el("label","");timeout.append(el("span","",t("Element wait (seconds)")),healthNumber(h.timeout_seconds,5,120,"Global default: 30",v=>h.timeout_seconds=v));fields.append(timeout);
   card.append(fields,el("p","sub",t("A writable message input is always required. The Send button may be hidden until typing, and no response is expected on a new chat.")),toggleRow("Also require Send button",h.require_send,v=>h.require_send=v),el("h3","rule-section-title",t("Required elements")));
   renderIndicatorList(card,h.indicators,false);
   card.append(btn(t("Check saved settings now"),()=>run(t("Checking website health…"),async()=>{
     healthCheckResult=await send("site_health_now",{name:model.name,version:model.version});
     note(t(healthCheckResult.status==="ready"?"Website healthy":healthCheckResult.status==="deferred"?"Health check deferred":"Website health check failed"),!["ready","deferred"].includes(healthCheckResult.status));
   }),"btn wide"),el("p","sub",t("Save changes before checking. Periodic results appear in Smart WebBridge and Debug center.")));
   if(healthCheckResult){
     const result=el("div","health-result "+(healthCheckResult.status==="ready"?"health-good":"health-attention"));
     result.append(el("strong","",t(healthCheckResult.status==="ready"?"Website healthy":healthCheckResult.status==="deferred"?"Health check deferred":"Website health check failed")));
     result.append(el("p","",t(healthCheckResult.reason||"unknown")+(healthCheckResult.elapsed_ms!=null?" · "+formatNum(healthCheckResult.elapsed_ms)+" ms":"")));
     if(healthCheckResult.indicator)result.append(el("p","",healthCheckResult.indicator));
     for(const [k,v] of Object.entries(healthCheckResult.elements||{}))result.append(el("p","sub",(healthCheckResult.indicator_names?.[k]||t(k))+" · "+t(v)));
     card.append(result);
   }
   view.append(card);
 }
 function renderCapturedIndicators(view){
   const tr=(en,fa)=>WB_I18N.lang==="fa"?fa:en;
   const box=el("section","rule-panel");box.append(heading(tr("Error & health indicators","نشانه‌های خطا و سلامت"),tr("Record what the page displays. The web panel decides what it means and what action to take.","نشانه‌های صفحه را ضبط کنید؛ تشخیص وضعیت و انتخاب اقدام در پنل وب انجام می‌شود.")));
   const select=el("select");select.setAttribute("aria-label",tr("Indicator scope","محدوده نشانه"));
   select.append(new Option(tr("Entire profile","تمام پروفایل"),""));
   for(const id of Object.keys(model.variants||{}))select.append(new Option(model.name+"/"+id,id));
   select.value=indicatorTarget;select.onchange=()=>{if(indicatorDraft&&!confirm(tr("Discard unsaved indicators?","نشانه‌های ذخیره‌نشده کنار گذاشته شوند؟"))){select.value=indicatorTarget;return}indicatorTarget=select.value;indicatorDraft=null;render()};
   if(!selectedVariant||modelPage!=="indicators")box.append(select);
   const target=indicatorTarget?model.variants[indicatorTarget]:model;
   if(!target){indicatorTarget="";indicatorDraft=null;return}
   if(!indicatorDraft)indicatorDraft=structuredClone(target.indicators||[]);
   const kinds=[["blocked",tr("Blocked / banned","مسدود شدن")],["rate_limited",tr("Rate limit","محدودیت مصرف")],["login_required",tr("Login required","نیاز به ورود")],["service_error",tr("Service error","خطای سرویس")],["required",tr("Required element","المان ضروری")],["other",tr("Other","سایر")]];
   for(const [index,item] of indicatorDraft.entries()){
     const row=el("div","indicator-card"),name=el("input"),kind=el("select"),selector=el("input");
     name.value=item.name;name.maxLength=80;name.setAttribute("aria-label",tr("Indicator name","نام نشانه"));name.oninput=()=>item.name=name.value;
     for(const [id,label] of kinds)kind.append(new Option(label,id));kind.value=item.kind;kind.onchange=()=>item.kind=kind.value;
     selector.value=item.selector;selector.maxLength=1000;selector.dir="ltr";selector.setAttribute("aria-label","CSS selector");selector.oninput=()=>item.selector=selector.value;
     const text=el("input");text.value=item.text||"";text.maxLength=300;text.placeholder=tr("Stable visible text (optional)","متن ثابت قابل مشاهده (اختیاری)");text.oninput=()=>item.text=text.value.trim()||null;
     row.append(name,kind,selector,text);
     const controls=el("div","row");controls.append(btn(t("Recapture"),()=>run(t("Capture alternative element…"),async()=>{Object.assign(item,await captureDynamicIndicator())})),btn(t("Test element"),()=>testDynamicIndicator(item)),btn(t("Remove"),()=>{indicatorDraft.splice(index,1);render()},"btn danger-link"));row.append(controls);box.append(row)
   }
   const add=btn(tr("Capture new indicator","ضبط نشانه جدید"),()=>run(t("Capture alternative element…"),async()=>{
     const {selector,text}=await captureDynamicIndicator();
     if(indicatorDraft.some(x=>x.selector===selector&&x.text===text))throw Error(t("This element is already captured"));
     indicatorDraft.push({id:crypto.randomUUID(),name:tr("Indicator ","نشانه ")+(indicatorDraft.length+1),kind:"other",selector,text})
   }),"btn wide");add.disabled=busy||indicatorDraft.length>=32;box.append(add);
   box.append(btn(tr("Save captured indicators","ذخیره نشانه‌های ضبط‌شده"),()=>run(t("Saving settings…"),async()=>{
     if(indicatorDraft.some(x=>!x.name.trim()||!x.selector.trim()))throw Error(tr("Complete every indicator","تمام نشانه‌ها را تکمیل کنید"));
     model=await send("indicator_capture",{name:model.name,version:model.version,revision:target.indicator_revision||0,variant:indicatorTarget||null,items:indicatorDraft});
     indicatorDraft=null;note(t("Saved to server"))
   }),"btn primary wide"));
   const old=model.fallback||{},legacy=[...(old.fatal_indicators||[]),...(old.site_health?.indicators||[])];
   if(legacy.length){const details=el("details","fold");details.append(el("summary","",tr("Existing legacy indicators (read only)","نشانه‌های قبلی (فقط خواندنی)")));for(const i of legacy)details.append(el("p","sub",i.name+" · "+i.selector));box.append(details)}
   view.append(box)
 }
 function renderRules(view){
   if(!ruleDraft)ruleDraft=structuredClone(model.fallback||{enabled:false,rules:[]});
   ruleDraft.fatal_indicators??=[];
   ruleDraft.site_health??={enabled:null,interval_seconds:null,timeout_seconds:null,require_send:false,indicators:[]};
   ruleDraft.site_health.indicators??=[];
   const intro=el("section","rule-panel rule-overview");
   const title=el("div","rule-panel-title");title.append(el("span","rule-panel-icon","↳"),heading(t("Fallback rules"),t("Choose what to detect and what WebBridge should do. Existing rules remain unchanged.")));intro.append(title);
   const stats=el("div","rule-stat-row");for(const [n,label] of [[ruleDraft.fatal_indicators.length,"Definite errors"],[ruleDraft.rules.length,"Conditional rules"]]){const cell=el("div","rule-stat");cell.append(el("strong","",formatNum(n)),el("span","",t(label)));stats.append(cell)}intro.append(stats);
   intro.append(toggleRow("Enable fallback rules",ruleDraft.enabled,v=>{ruleDraft.enabled=v;render()}));
   intro.append(btn(t("Save all rules and health settings"),()=>run(t("Saving settings…"),async()=>{
     for(const r of ruleDraft.rules){if(!r.name.trim()||!r.actions.length||r.groups.some(g=>g.conditions.some(c=>["exists","missing"].includes(c.kind)&&!c.selector.trim())))throw Error(t("Complete every rule before saving"))}
     for(const i of [...ruleDraft.fatal_indicators,...ruleDraft.site_health.indicators])if(!i.name.trim()||!i.selector.trim()||("error" in i&&!i.error.trim()))throw Error(t("Complete every indicator before saving"));
     model=await send("fallback",{name:model.name,version:model.version,fallback:ruleDraft});ruleDraft=structuredClone(model.fallback);note(t("Fallback rules saved"));
   }),"btn primary wide"));
   view.append(intro);
   renderHealthRules(view);
   const fatal=el("section","rule-panel rule-overview fatal-panel"),fatalTitle=el("div","rule-panel-title");
   fatalTitle.append(el("span","rule-panel-icon fatal-icon","!"),heading(t("Definite error detection"),t("If ANY captured error element is visible, return its error immediately. No timeout or combined condition is required.")));fatal.append(fatalTitle);
   if(!ruleDraft.enabled)fatal.append(el("p","rule-warning",t("Enable fallback rules to activate error indicators.")));
   fatal.append(el("p","sub",t("Also checked during site health checks. Does not reload, clear cookies, or resend messages.")));
   renderIndicatorList(fatal,ruleDraft.fatal_indicators,true);view.append(fatal);
   const builder=el("section","rule-panel rule-overview");builder.append(el("h3","",t("Conditional rules")),el("p","",t("Use a template for common failures. Advanced conditions and recovery actions are optional.")));
   const addRule=(kind)=>{
     if(ruleDraft.rules.length>=20)return;
     const timeout=kind==="timeout",element=kind==="element",sendFailed=kind==="send";
     const condition=element?{kind:"exists",selector:"",seconds:6,negate:false}:sendFailed?{kind:"send_failed",selector:"",seconds:6,negate:false}:newCondition();
     ruleDraft.rules.push({name:t(timeout?"Response timeout":element?"Element visible":sendFailed?"Send failed":"Custom rule"),enabled:true,stage:sendFailed?"failure":element?"before_send":"waiting",operator:"and",groups:[{operator:"and",negate:false,conditions:[condition,...(timeout?[{kind:"generating",selector:"",seconds:6,negate:true}]:[])]}],actions:["error"],error:t(timeout?"Response timeout":element?"Website error indicator detected":sendFailed?"Send failed":"Fallback rule matched")});
     editingRule=ruleDraft.rules.length-1;render();
   };
   const templates=el("div","rule-template-grid");for(const [kind,label] of [["element","Element appears"],["timeout","Response timeout"],["send","Send failed"],["custom","Custom rule"]])templates.append(btn(t(label),()=>addRule(kind),"btn"));builder.append(templates);view.append(builder);
   if(!ruleDraft.rules.length)view.append(el("p","rules-empty",t("No conditional rules yet.")));
   ruleDraft.rules.forEach((rule,ri)=>{
     const card=el("div","rule-panel rule-card");const head=el("div","rule-heading");head.append(el("span","rule-number",String(ri+1)),el("b","",rule.name),el("span","rule-state",t(rule.enabled?"Enabled":"Disabled")),btn(t(editingRule===ri?"Done":"Edit"),()=>{editingRule=editingRule===ri?null:ri;render()}));card.append(head);
     const summary=el("div","rule-summary");const condition=el("div","summary-line");condition.append(el("span","summary-label",t("If")),el("span","summary-text",describeRule(rule)));const action=el("div","summary-line");action.append(el("span","summary-label",t("Then")),el("span","summary-text",rule.actions.map(id=>t(actionKinds.find(a=>a[0]===id)?.[1]||id)).join(" → ")));summary.append(condition,action);card.append(summary);
     if(editingRule!==ri){view.append(card);return}
     const edit=el("div","rule-edit");edit.append(el("label","",t("Rule name")),ruleInput(rule.name,"Rule name",v=>rule.name=v));const moveRow=el("div","row");moveRow.append(btn("↑ "+t("Move up"),()=>{if(ri){[ruleDraft.rules[ri-1],ruleDraft.rules[ri]]=[rule,ruleDraft.rules[ri-1]];editingRule=ri-1;render()}}),btn("↓ "+t("Move down"),()=>{if(ri<ruleDraft.rules.length-1){[ruleDraft.rules[ri+1],ruleDraft.rules[ri]]=[rule,ruleDraft.rules[ri+1]];editingRule=ri+1;render()}}),btn(t("Delete"),()=>{if(confirm(t("Delete rule?"))){ruleDraft.rules.splice(ri,1);editingRule=null;render()}},"btn danger-link"));edit.append(moveRow,toggleRow("Enabled",rule.enabled,v=>rule.enabled=v));card.append(edit);
     card.append(el("label","rule-section-title",t("1. When to check")),ruleSelect([["before_send","Before sending"],["waiting","Waiting for response…"],["failure","On failure"]],rule.stage,v=>rule.stage=v));
     const complex=rule.groups.length>1||rule.groups.some(g=>g.negate||g.conditions.some(c=>c.negate)),advanced=complex||advancedRules.has(rule);
     const stepHead=el("div","rule-heading");stepHead.append(el("b","",t("2. What to detect")));if(!complex)stepHead.append(btn(t(advanced?"Hide advanced conditions":"Advanced conditions"),()=>{if(advanced)advancedRules.delete(rule);else advancedRules.add(rule);render()}));card.append(stepHead);
     if(advanced&&rule.groups.length>1)card.append(ruleSelect([["and","AND · All"],["or","OR · Any"]],rule.operator,v=>rule.operator=v));
     rule.groups.forEach((group,gi)=>{
       const g=el("div",advanced?"rule-group":"simple-condition-group");
       if(advanced){const gh=el("div","rule-heading");gh.append(el("b","",t("Condition group")+" "+(gi+1)),btn(t("Delete"),()=>{if(rule.groups.length>1){rule.groups.splice(gi,1);render()}},"btn danger-link"));g.append(gh,toggleRow("NOT · Negate group",group.negate,v=>group.negate=v))}
       if(group.conditions.length>1)g.append(ruleSelect([["and","AND · All"],["or","OR · Any"]],group.operator,v=>group.operator=v));
       group.conditions.forEach((c,ci)=>{
         const row=el("div","rule-condition");const top=el("div","rule-heading");top.append(ruleSelect(conditionKinds,c.kind,v=>{c.kind=v;render()}));if(group.conditions.length>1)top.append(btn("×",()=>{group.conditions.splice(ci,1);render()},"btn danger-link"));row.append(top);
         if(["exists","missing"].includes(c.kind)){
           const field=ruleInput(c.selector,"CSS selector",v=>c.selector=v);field.dir="ltr";row.append(field);
           const captureRow=el("div","row");captureRow.append(btn(t("Capture element"),()=>run(t("Capture alternative element…"),async()=>{c.selector=await captureRuleSelector();note(t("Element found"))})),btn(t("Test element"),()=>testRuleSelector(c.selector)));row.append(captureRow);
         }else if(c.kind==="no_response")row.append(ruleInput(c.seconds,"seconds short",v=>c.seconds=v,"number"));
         if(advanced)row.append(toggleRow("NOT",c.negate,v=>c.negate=v));g.append(row);
       });
       g.append(btn(t("Add condition"),()=>{if(group.conditions.length<8){group.conditions.push(newCondition());render()}},"btn wide"));card.append(g);
     });
     if(advanced)card.append(btn(t("Add group"),()=>{if(rule.groups.length<6){rule.groups.push({operator:"and",negate:false,conditions:[newCondition()]});render()}},"btn wide"));
     card.append(el("label","rule-section-title",t("3. Then perform actions")));
     for(const [id,label] of actionKinds)card.append(toggleRow(label,rule.actions.includes(id),v=>{rule.actions=v?[...rule.actions,id]:rule.actions.filter(x=>x!==id);render()}));
     if(rule.actions.includes("clear_site_data"))card.append(el("p","rule-warning",t("Clearing site data can sign you out.")));
     const order=el("div","rule-order");for(const [i,id] of rule.actions.filter(x=>x!=="error"&&x!=="stop").entries()){const line=el("div","rule-heading");line.append(el("span","",String(i+1)+". "+t(actionKinds.find(a=>a[0]===id)[1])),btn("↑",()=>{const at=rule.actions.indexOf(id);if(at>0){[rule.actions[at-1],rule.actions[at]]=[rule.actions[at],rule.actions[at-1]];render()}}));order.append(line)}card.append(order);
     card.append(el("label","",t("Error message")),ruleInput(rule.error,"Error message",v=>rule.error=v));view.append(card);
   });
 }
 const effortOpen=new Map(),effortDrafts=new Map(),effortResults=new Map();
 function reasoningCards(container,variant=null){
   const v=variant===null?model:model.variants[variant],group=model.name+":"+String(variant),levels=["none","minimal","low","medium","high","xhigh"];
   const tr=(en,fa)=>WB_I18N.lang==="fa"?fa:en;
   container.append(el("h3","",tr("Thinking levels","سطوح تفکر")),el("p","sub",tr("Choose a level. Record how to select it, then test it without sending a message.","یک سطح را انتخاب کنید. روش انتخاب آن را ضبط و سپس بدون ارسال پیام آزمایش کنید.")));
   const list=el("div","preset-grid");
   for(const level of levels){
     const action="reasoning_"+level,key=group+":"+level,steps=v.workflows?.[action]||[],confirmation=v.workflows?.[action+"_confirm"]?.[0];
     const box=el("details","preset-card");box.open=effortOpen.get(group)===level;
     const title=el("summary","",t("Effort "+level)+" · "+(steps.length?t("Recorded"):t("Not configured")));box.append(title);
     box.addEventListener("toggle",()=>{if(box.open){effortOpen.set(group,level);for(const other of list.children)if(other!==box)other.open=false}else if(effortOpen.get(group)===level)effortOpen.delete(group)});
     const fields=el("div","reasoning-fields"),actions=el("div","row");
     const save=async(name,recorded)=>{const payload={name:model.name,version:model.version,action:name,steps:recorded};if(variant!==null)Object.assign(payload,{variant,variant_revision:model.variants[variant].revision||0});model=await send(variant===null?"workflow":"variant_workflow",payload);effortResults.delete(key)};
     const replay=async(recorded)=>{if(variant!==null&&v.steps?.length)await tools.workflow({steps:v.steps,value:"",reasoning_preset:true});await tools.workflow({steps:recorded,value:"",reasoning_preset:true})};
     const test=async(fn,success)=>{try{await fn();effortResults.set(key,{ok:true,text:success});note(success)}catch(e){effortResults.set(key,{ok:false,text:error(e.message)});throw e}};
     actions.append(btn(steps.length?t("Record again"):t("Record preset"),()=>run(t("Recording action…"),async()=>{await save(action,await tools.record(true));note(t("Preset saved. Test it before validation."))}),"btn primary"));
     const testBtn=btn(t("Test preset"),()=>run(t("Replaying action…"),()=>test(()=>replay(confirmation?[...steps,confirmation]:steps),confirmation?tr("Preset and confirmation passed.","حالت تفکر و تأیید آن موفق بود."):tr("Preset replayed. Check the selected mode on the website.","حالت اجرا شد؛ انتخاب صحیح را در سایت بررسی کنید."))));testBtn.disabled=busy||!steps.length;actions.append(testBtn);
     if(variant!==null&&steps.length)actions.append(btn(t("Remove"),()=>run(t("Saving settings…"),()=>save(action,[]))));
     fields.append(actions,el("p","sub",tr("Record clicks on the website’s thinking menu, or use advanced capture for unusual controls.","کلیک‌های منوی تفکر سایت را ضبط کنید؛ برای کنترل‌های خاص از ضبط پیشرفته استفاده کنید.")));
     const advanced=el("details","fold");advanced.append(el("summary","",tr("Advanced / custom control","پیشرفته / کنترل سفارشی")),btn(t("Capture custom control"),()=>run(t("Recording action…"),async()=>{await save(action,await tools.record(true,true));note(t("Preset saved. Test it before validation."))})));fields.append(advanced);
     fields.append(el("label","",tr("Optional: verify selected mode","اختیاری: تأیید حالت انتخاب‌شده")),el("p","sub",tr("Enter the exact visible text of the selected mode, then capture that element.","متن دقیق حالت انتخاب‌شده را وارد و سپس همان المان را انتخاب کنید.")));
     const expected=el("input");expected.placeholder=tr("e.g. Extended","مثلاً Extended");expected.value=effortDrafts.get(key)??confirmation?.fixed_value??"";expected.disabled=busy;expected.addEventListener("input",()=>effortDrafts.set(key,expected.value));fields.append(expected);
     const controls=el("div","row");
     controls.append(btn(tr("Capture confirmation","انتخاب نشانگر تأیید"),()=>run(t("Capture alternative element…"),async()=>{const value=expected.value.trim().replace(/\s+/g," ");if(!value)throw Error(t("Enter the exact indicator text before capturing"));const locator=await tools.capture("condition",true);locator.role="condition";await save(action+"_confirm",[{operation:"verify",target:locator,check:"text",fixed_value:value}]);effortDrafts.delete(key);note(t("Reasoning confirmation saved"))})));
     const check=btn(tr("Test confirmation","تست نشانگر"),()=>run(t("Testing element…"),()=>test(async()=>{await tools.testLocator(confirmation.target);await tools.workflow({steps:[confirmation],value:"",reasoning_preset:true})},tr("Confirmation text matched.","متن نشانگر درست است."))));check.disabled=busy||!confirmation;controls.append(check);
     if(variant!==null&&confirmation)controls.append(btn(t("Remove"),()=>run(t("Saving settings…"),async()=>{await save(action+"_confirm",[]);effortDrafts.delete(key)})));
     fields.append(controls);if(confirmation)fields.append(el("p","sub",tr("Saved text: ","متن ذخیره‌شده: ")+confirmation.fixed_value));
     const result=effortResults.get(key);if(result)fields.append(el("div","test-result "+(result.ok?"ok-result":"fail-result"),result.text));
     box.append(fields);list.append(box);
   }
   container.append(list);
 }
 function render(){
  const view=$("view");const body=panel.querySelector(".body"),scroll=scrollToStart?0:body.scrollTop;scrollToStart=false;view.replaceChildren();const action=$("setupAction");action.hidden=true;action.replaceChildren();requestAnimationFrame(()=>{body.scrollTop=scroll});
  if(!model){
    const intro=el("div","intro-card");intro.append(el("span","eyebrow",tr("WEBSITE SETUP","راه‌اندازی وب‌سایت")),heading(tr("Connect this website","اتصال این وب‌سایت"),tr("Create a website connection, capture its message controls, then validate the model.","اتصال سایت را بسازید، المان‌های پیام را انتخاب کنید و سپس مدل را اعتبارسنجی کنید.")),el("div","site-chip","● "+pageURL.hostname));view.append(intro);
    if(activeMenu==="accounts"){renderAccounts(view);view.append(btn(tr("Back to setup","بازگشت به راه‌اندازی"),()=>{activeMenu="mapping";render()}));return}
    view.append(setupFlow(false,0,false));
    if(models.length){
      view.append(heading(tr("Existing website profiles","پروفایل‌های این وب‌سایت"),tr("Select the saved connection you want to configure. Your existing models and settings are kept.","اتصال ذخیره‌شده را انتخاب کنید. مدل‌ها و تنظیمات قبلی حفظ می‌شوند.")));
      for(const existing of models){const card=el("div","setup-card");card.append(el("h3","",existing.name),el("p","sub",Object.keys(existing.variants||{}).length+" "+tr("models","مدل")),btn(tr("Open profile","باز کردن پروفایل"),()=>run(t("Attaching model…"),async()=>{await setModel(await send("bind",{name:existing.name,provider_mode:true}))}),"btn primary wide"));view.append(card)}
      view.append(btn(t("Website accounts"),async()=>{try{await refreshAccounts();activeMenu="accounts";render()}catch(e){note(e.message,true)}},"btn wide"));return;
    }
    const label=el("label","",tr("Website profile ID","شناسه پروفایل سایت")),input=el("input");input.placeholder=suggestedProfile();input.value=draftName||suggestedProfile();input.maxLength=80;input.setAttribute("aria-label",label.textContent);input.autocomplete="off";input.spellcheck=false;input.addEventListener("input",()=>draftName=input.value);input.disabled=busy;
    view.append(label,input,el("p","field-help",tr("A profile is this website's connection and shared settings in your browser. It can contain several API models.","پروفایل یعنی اتصال این سایت و تنظیمات مشترک آن در مرورگر شما. هر پروفایل می‌تواند چند مدل API داشته باشد.")));
    const advanced=el("div");const first=el("input");first.value=firstModelName;first.placeholder="default";first.maxLength=80;first.disabled=busy;first.setAttribute("aria-label",tr("First model ID (optional)","شناسه اولین مدل (اختیاری)"));first.oninput=()=>{firstModelName=first.value;preview.textContent=(input.value.trim()||suggestedProfile())+"/"+(firstModelName.trim()||"default")};
    advanced.append(el("label","",tr("First model ID (optional)","شناسه اولین مدل (اختیاری)")),first,el("p","field-help",tr("Leave blank to use default. Add other models later if the website has a model selector.","خالی بگذارید تا مدل default ساخته شود. اگر سایت چند مدل دارد بعداً اضافه کنید.")));
    view.append(fold(tr("Customize model ID","تنظیم شناسه مدل"),"first-model",advanced));
    const preview=el("code","setup-model-id",(input.value.trim()||suggestedProfile())+"/"+(firstModelName.trim()||"default"));
    input.addEventListener("input",()=>preview.textContent=(input.value.trim()||suggestedProfile())+"/"+(firstModelName.trim()||"default"));
    view.append(el("p","field-help",tr("API model ID that will be created:","شناسه مدل API که ساخته خواهد شد:")),preview);
    const create=btn(tr("Connect website & continue","اتصال سایت و ادامه"),()=>run(tr("Creating website profile…","در حال ساخت پروفایل سایت…"),async()=>{
      const name=input.value.trim(),id=firstModelName.trim()||"default";
      if(!validId(name)||!validId(id))throw Error(tr("Use Latin letters, numbers, dots, underscores or hyphens; start with a letter or number.","از حروف لاتین، اعداد، نقطه، زیرخط یا خط تیره استفاده کنید؛ ابتدا حرف یا عدد باشد."));
      await setModel(await send("create",{name,provider_mode:true}));draftName="";firstModelName="";
      await createVariant(id);
    }),"btn primary wide");view.append(create);input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!busy){e.preventDefault();create.click()}});
    view.append(btn(t("Website accounts"),async()=>{try{await refreshAccounts();activeMenu="accounts";render()}catch(e){note(e.message,true)}},"btn wide"));
    const imp=el("div","section");imp.append(el("h3","",t("Import saved model")));const file=el("input","file");file.type="file";file.id="model-file";file.accept=".webmodel,.json";file.addEventListener("change",async()=>{try{if(!file.files[0])return;importFile=JSON.parse(await file.files[0].text());draftName=importFile.name||"";note(tr("Import loaded. Confirm the website profile ID.","فایل وارد شد. شناسه پروفایل سایت را تأیید کنید."));render()}catch{note(t("Invalid file"),true)}});const tile=el("div","import-tile");const filename=el("span","filename",importFile?t("Model file loaded"):t("No file selected"));tile.append(btn(t("Choose file"),()=>file.click()),filename);imp.append(file,tile,btn(importFile?t("Import ")+(draftName||"model"):t("Import into current website"),()=>run(t("Importing model…"),async()=>{if(!importFile)throw Error(t("Choose a .webmodel file"));if(new URL(importFile.url).origin!==pageURL.origin)throw Error(t("Open the original model website before importing"));await setModel(await send("import",{...importFile,name:input.value.trim()||importFile.name}));importFile=null}),"btn wide"));view.append(imp);
    return;
  }
  if(selectedVariant&&!model.variants?.[selectedVariant])selectedVariant="";
  const nav=el("div","workspace-nav"),profile=el("select"),selector=el("select");
  const caption=el("div","profile-caption");caption.append(el("span","",pageURL.hostname),el("strong","",tr("Website profile: ","پروفایل سایت: ")+model.name));nav.append(caption);
  if(modelPage==="shared")nav.append(el("p","scope-explain",tr("Editing profile-wide defaults, not a single model.","در حال ویرایش پیش‌فرض‌های کل پروفایل، نه یک مدل.")));
  nav.append(el("label","",tr("API model","مدل API")));selector.setAttribute("aria-label",tr("API model","مدل API"));
  selector.append(new Option(Object.keys(model.variants||{}).length?tr("Select a model","انتخاب مدل"):tr("No model yet","هنوز مدلی ساخته نشده"),""));
  for(const id of Object.keys(model.variants||{}))selector.append(new Option(id,id));
  selector.value=selectedVariant;selector.disabled=busy;
  selector.onchange=()=>{selectedVariant=selector.value;actionName="";activeMenu="mapping";modelPage="overview";go(selectedVariant&&requiredCount()===3?"overview":"elements")};
  const selectRow=el("div","model-select-row");selectRow.append(selector,btn(tr("+ Model","+ مدل"),()=>{newVariantName="";activeMenu="mapping";go("create")}));nav.append(selectRow);
  if(selectedVariant)nav.append(el("p","setup-model-id",model.name+"/"+selectedVariant));
  const options=el("div");
  options.append(el("p","field-help",tr("A website profile groups models that use the same site and browser session. Each model has its own API ID, activation and overrides.","پروفایل سایت، مدل‌هایی را که از یک سایت و نشست مرورگر استفاده می‌کنند گروه‌بندی می‌کند. هر مدل شناسه API، روش انتخاب و تنظیمات اختصاصی خود را دارد.")));
  const available=[model,...models.filter(m=>m.name!==model.name)];
  if(available.length>1){
    for(const m of available)profile.append(new Option(m.name,m.name));profile.value=model.name;profile.disabled=busy;
    profile.onchange=()=>run(tr("Opening profile…","باز کردن پروفایل…"),async()=>{await setModel(await send("bind",{name:profile.value,provider_mode:true}))});
    options.append(el("label","",tr("Switch website profile","تغییر پروفایل سایت")),profile)
  }
  options.append(btn(tr("Profile defaults (shared)","پیش‌فرض‌های مشترک پروفایل"),()=>{activeMenu="mapping";go("shared")},"btn wide"),btn(t("Website accounts"),async()=>{activeMenu="accounts";try{await refreshAccounts()}catch(e){note(e.message,true)}render()},"btn wide"),el("p","field-help",tr("Accounts save and switch login sessions on this browser. They are separate from API models.","حساب‌ها نشست‌های ورود همین مرورگر را ذخیره و جابه‌جا می‌کنند؛ با مدل API متفاوت‌اند.")));
  nav.append(fold(tr("Profile & accounts","پروفایل و حساب‌ها"),"profile-options",options));view.append(nav);
  if(activeMenu==="accounts"){renderAccounts(view);view.append(btn(tr("Back to setup","بازگشت به راه‌اندازی"),()=>{activeMenu="mapping";go("overview")}));return}
  if(modelPage!=="shared"&&(!selectedVariant||modelPage==="create")){
    view.append(setupFlow(true,0,false));
    view.append(heading(tr("Add an API model","افزودن مدل API"),tr("Use the website’s current model unless you need to record a model selection.","از مدل فعلی سایت استفاده کنید مگر اینکه لازم باشد انتخاب مدل خاصی را ضبط کنید.")));
    const input=el("input");input.placeholder="default";input.value=newVariantName;input.disabled=busy;input.oninput=()=>newVariantName=input.value;
    view.append(el("label","",tr("Model ID","شناسه مدل")),input);
    const create=record=>createVariant(newVariantName.trim()||"default",record);
    view.append(btn(tr("Use current website model","استفاده از مدل فعلی سایت"),()=>run(t("Saving settings…"),()=>create(false)),"btn primary wide"),btn(tr("Record model selection","ضبط انتخاب مدل"),()=>run(t("Recording action…"),()=>create(true)),"btn wide"));
    if(Object.keys(model.variants||{}).length){const source=el("select");for(const key of Object.keys(model.variants))source.append(new Option(key,key));view.append(el("label","",tr("Duplicate from","کپی از مدل")),source,btn(tr("Duplicate model","کپی مدل"),()=>run(t("Saving settings…"),async()=>{const id=newVariantName.trim();if(!id)throw Error(tr("Enter a new model ID","شناسه مدل جدید را وارد کنید"));model=await send("variant_duplicate",{name:model.name,version:model.version,variant:id,source:source.value,source_revision:model.variants[source.value].revision||0});selectedVariant=id;newVariantName="";go("elements")}),"btn wide"))}
    return;
  }
  const id=selectedVariant,v=model.variants?.[id]||{},effective={...model.elements,...(v.elements||{})};
  const saveVariant=(op,extra)=>send(op,{name:model.name,version:model.version,variant:id,variant_revision:model.variants[id].revision||0,...extra});
  const count=["input","send","response"].filter(k=>effective[k]).length,ready=readyVariant(v);
  if(modelPage!=="shared"){
    view.append(setupFlow(true,count,ready));
    const advanced=el("div","advanced-nav"),pages=[["activation",tr("Model selection","انتخاب مدل")],["conversation",tr("Conversation","گفتگو")],["thinking",tr("Thinking","تفکر")],["workflows",tr("Workflows","عملیات")],["indicators",tr("Error indicators","نشانه‌های خطا")],["recovery",tr("Recovery","بازیابی")]];
    for(const [key,label] of pages)advanced.append(btn(label,()=>go(key),"btn "+(modelPage===key?"active":"")));
    const advancedFold=fold(tr("Optional model settings","تنظیمات اختیاری مدل"),"model-advanced",advanced);if(pages.some(x=>x[0]===modelPage))advancedFold.open=true;view.append(advancedFold);
    action.hidden=false;
    if(count!==3){
      const next=roles.find(r=>r[2]&&!effective[r[0]]);
      action.append(el("p","",tr("Capture all three required elements before validation.","قبل از اعتبارسنجی، هر سه المان ضروری را انتخاب کنید.")),modelPage==="elements"&&next?btn(tr("Capture next: ","انتخاب بعدی: ")+next[1],()=>captureVariantRole(next[0]),"btn primary"):btn(tr("Continue to capture","ادامه و انتخاب المان‌ها"),()=>go("elements"),"btn primary"));
    }else{
      action.append(el("p","",ready?(v.availability&&v.availability!=="ready"?tr("Validation passed; current availability: ","اعتبارسنجی موفق؛ وضعیت فعلی: ")+t(v.availability):tr("Model is ready for API requests. Revalidate after changes.","مدل برای درخواست API آماده است. پس از تغییرات دوباره اعتبارسنجی کنید.")):tr("All required elements are captured. Run a real test to activate this model.","همه المان‌های ضروری ثبت شده‌اند. برای فعال شدن مدل یک تست واقعی اجرا کنید.")),btn(ready?tr("Run validation again","اعتبارسنجی مجدد"):tr("Run validation","اجرای اعتبارسنجی"),()=>void validateSelected(),"btn success"));
    }
  }
  if(modelPage==="overview"){
    view.append(heading(tr("Model setup","راه‌اندازی مدل"),tr("The steps below are enough for a basic website. Other settings are optional.","برای یک سایت ساده همین مراحل کافی‌اند. تنظیمات دیگر اختیاری هستند.")));
    const summary=el("div","setup-card");summary.append(el("h3","",id),el("p","setup-model-id",model.name+"/"+id),el("span","pill "+(ready?"ready":v.status==="error"?"error":"draft"),ready?(v.availability&&v.availability!=="ready"?tr("Validated","اعتبارسنجی شده")+" · "+t(v.availability):tr("Ready for API","آماده API")):t(v.status||"draft")));
    for(const [role,label] of roles.filter(r=>r[2])){
      const line=el("div","setup-check");
      line.append(el("span","",label));
      if(effective[role])line.append(el("span","done",tr("✓ Captured","✓ ثبت شده")));
      else{
        const pick=btn(tr("Capture","انتخاب"),()=>{go("elements");void captureVariantRole(role)});
        pick.setAttribute("aria-label",tr("Capture: ","انتخاب: ")+label);line.append(pick);
      }
      summary.append(line);
    }
    view.append(summary,el("p","field-help",tr("First send a sample message on the website. Then capture its input, send button and the assistant’s response. The smart response capture learns the message boundary from that sample.","ابتدا در سایت یک پیام نمونه بفرستید. سپس ورودی پیام، دکمه ارسال و پاسخ دستیار را انتخاب کنید. Capture هوشمند مرز پیام را از همان نمونه یاد می‌گیرد.")));
    const settings=el("div","setup-card");settings.append(el("h3","",tr("Website behavior","رفتار سایت")),el("p","sub",v.activation_mode==="workflow"?tr("Uses recorded model selection","از انتخاب ضبط‌شده مدل استفاده می‌کند"):tr("Uses the current website model","از مدل فعلی سایت استفاده می‌کند")),el("p","setup-model-id",config().home_url),el("p","field-help",tr("If a new chat needs a special URL, button or model selection, configure it before validation.","اگر گفتگوی جدید به آدرس خاص، دکمه یا انتخاب مدل نیاز دارد، قبل از اعتبارسنجی تنظیم کنید.")));
    const links=el("div","row");links.append(btn(tr("Model selection","انتخاب مدل"),()=>go("activation")),btn(tr("Conversation settings","تنظیمات گفتگو"),()=>go("conversation")));settings.append(links);view.append(settings);
    return
  }
  if(modelPage==="conversation"){
    const cfg=config(),draft=sessionDraft||{...cfg};sessionDraft=draft;
    view.append(heading(tr("Conversation settings","تنظیمات گفتگو"),tr("Inherited unless saved as a model override.","تا زمان ذخیره اختصاصی، از پروفایل ارث می‌رسد.")),el("p","sub",v.session?tr("Custom","اختصاصی"):tr("Inherited / default","ارث‌بری‌شده / پیش‌فرض")));
    const home=el("input");home.value=draft.home_url;home.oninput=()=>draft.home_url=home.value;view.append(el("label","",t("Home URL (new empty conversation)")),home);
    const strategy=el("select");for(const [k,l] of [["current","Keep current conversation"],["home","Open Home URL"],["button","Click New chat / recorded action"],["private","Private chat / recorded action"]])strategy.append(new Option(t(l),k));strategy.value=draft.strategy;strategy.onchange=()=>draft.strategy=strategy.value;view.append(el("label","",t("Fresh chat strategy")),strategy);
    for(const [k,l] of [["fresh_each_request","Start fresh for every API request"],["strict_completion","Require Stop / Completion signal"]]){const row=el("label","session-check"),check=el("input");check.type="checkbox";check.checked=!!draft[k];check.onchange=()=>draft[k]=check.checked;row.append(check,document.createTextNode(t(l)));view.append(row)}
    const quiet=el("input");quiet.type="number";quiet.min=3;quiet.max=20;quiet.value=draft.quiet_seconds;quiet.oninput=()=>draft.quiet_seconds=Number(quiet.value);view.append(el("label","",t("Quiet time fallback (seconds)")),quiet,btn(t("Save conversation settings"),()=>run(t("Saving settings…"),async()=>{model=await saveVariant("variant_session",{session:draft});sessionDraft=null;note(t("Saved to server"))}),"btn primary wide"),btn(tr("Use inherited","استفاده از پیش‌فرض"),()=>run(t("Saving settings…"),async()=>{model=await saveVariant("variant_session",{session:null});sessionDraft=null}),"btn wide"));return
  }
  if(modelPage==="recovery"){
    view.append(heading(tr("Recovery and health","بازیابی و سلامت"),tr("Server-owned policy; changes affect only this model.","سیاست سمت سرور؛ تغییرات فقط برای همین مدل است.")));
    if(!policyData){view.append(btn(t("Refresh"),()=>run(t("Loading models…"),async()=>{policyData=await saveVariant("variant_policy_get",{})}),"btn primary wide"));return}
    const data=policyData,overrides=structuredClone(data.overrides||{}),recovery=overrides.recovery||{},effectivePolicy=data.effective.recovery;
    for(const key of ["enabled","on_send_failure","on_response_failure"]){const label=el("label","",tr({enabled:"Enable recovery",on_send_failure:"On send failure",on_response_failure:"On response failure"}[key],{enabled:"فعال‌سازی بازیابی",on_send_failure:"خطای ارسال",on_response_failure:"خطای پاسخ"}[key])),select=el("select");for(const [value,title] of [["inherit",tr("Inherited","ارث‌بری")],["true",tr("Enabled","فعال")],["false",tr("Disabled","غیرفعال")]])select.append(new Option(title,value));select.value=key in recovery?String(recovery[key]):"inherit";select.onchange=()=>{if(select.value==="inherit")delete recovery[key];else recovery[key]=select.value==="true"};view.append(label,select,el("p","sub",tr("Effective: ","مقدار مؤثر: ")+String(effectivePolicy[key])+" · "+data.sources.recovery[key]))}
    view.append(btn(t("Save"),()=>run(t("Saving settings…"),async()=>{if(Object.keys(recovery).length)overrides.recovery=recovery;else delete overrides.recovery;policyData=await saveVariant("variant_policy_save",{policy_revision:data.revision,overrides});note(t("Saved to server"))}),"btn primary wide"));return
  }
  if(modelPage==="activation"){view.append(heading(tr("Model activation","انتخاب مدل"),tr("Record how the website selects this model.","روش انتخاب این مدل در سایت را ضبط کنید.")),el("p","sub",v.activation_mode==="default"?tr("Uses current website model","استفاده از مدل فعلی سایت"):tr("Recorded activation","انتخاب ضبط‌شده")),btn(t("Record model activation"),()=>run(t("Recording action…"),async()=>{model=await saveVariant("variant_save",{activation_mode:"workflow",steps:await tools.record(true)})}),"btn primary wide"),btn(t("Use website default model"),()=>run(t("Saving settings…"),async()=>{model=await saveVariant("variant_save",{activation_mode:"default",steps:[]})}),"btn wide"));if(v.steps?.length)view.append(btn(t("Test recording"),()=>run(t("Replaying action…"),async()=>{await tools.workflow({steps:v.steps,value:"",reasoning_preset:true});note(t("Recording replay completed. Check the selected model on the website."))}),"btn wide"));return}
  if(modelPage==="thinking"){reasoningCards(view,id);return}
  if(modelPage==="elements"){
    view.append(heading(tr("Capture message controls","انتخاب المان‌های پیام"),tr("Send a sample message on the website first. Click Capture, hover over the requested element, and confirm the highlighted selection.","ابتدا یک پیام نمونه در سایت بفرستید. روی انتخاب المان بزنید، نشانگر را روی المان موردنظر ببرید و انتخاب را تأیید کنید.")));
    const progressBar=el("div","progress"),bar=el("span");bar.style.width=(count/3*100)+"%";progressBar.append(bar);view.append(progressBar,el("p","step-guide",count+"/3 "+tr("required elements captured","المان ضروری ثبت شده")));
    const optional=el("div");
    for(const [role,label,required] of roles){
      const loc=effective[role],card=el("div","element"+(loc?" mapped":"")),head=el("div","element-head"),title=el("div");
      title.append(el("strong","element-title",label),el("p","sub",loc?(v.elements?.[role]?tr("Captured for this model","ثبت‌شده برای این مدل"):tr("Inherited from profile","ارث‌بری از پروفایل")):(required?t("Required"):t("Optional"))));
      const capture=manual=>captureVariantRole(role,manual);
      head.append(title,btn(loc?t("Recapture"):t("Capture"),()=>capture(role!=="response"),loc?"btn":"btn primary"));card.append(head);
      if(role==="response")card.append(el("p","sub",tr("Hover over one assistant reply. Smart capture attempts to learn the full message and future responses.","روی یک پاسخ دستیار قرار بگیرید. Capture هوشمند تلاش می‌کند کل پیام و پاسخ‌های بعدی را یاد بگیرد.")));
      if(role==="response"&&loc?.response_pattern)card.append(el("p","step-guide",t(loc.response_pattern.kind==="heading"?"Learned author boundary":"Learned message boundary")));
      const row=el("div","row");
      if(loc)row.append(btn(t("Test"),()=>run(t("Testing element…"),async()=>{const r=await tools.testLocator(loc);note(statusText({...r,ok:true}),!!r.scopeMismatch)})));
      const extra=el("div","row");extra.append(btn(t("Capture custom control"),()=>capture(true)));
      if(v.elements?.[role])extra.append(btn(tr("Remove override","حذف تنظیم اختصاصی"),()=>run(t("Saving settings…"),async()=>{model=await saveVariant("variant_element",{role,locator:null})})));
      card.append(row,fold(tr("Element options","گزینه‌های المان"),"variant-options-"+role,extra));(required?view:optional).append(card);
    }
    const scopeBox=el("div"),scope=el("select");for(const [k,l] of [["auto","Automatic (recommended)"],["any","Any page"],["home","Home"],["chat","In chat"]])scope.append(new Option(t(l),k));scope.value=capturePhase;scope.disabled=busy;scope.onchange=()=>capturePhase=scope.value;
    scopeBox.append(el("p","field-help",tr("Use automatic scope for most sites. Change only when the home and conversation views need different mappings.","برای بیشتر سایت‌ها از حالت خودکار استفاده کنید. فقط اگر صفحه اصلی و گفتگو المان‌های متفاوت دارند تغییر دهید.")),el("label","",t("Capture scope")),scope,el("p","phase-summary",t("Current page")+": "+phaseText(currentPhase())));
    view.append(fold(tr("Optional elements","المان‌های اختیاری"),"variant-optional",optional),fold(tr("Advanced capture scope","محدوده پیشرفته انتخاب المان"),"variant-scope",scopeBox));return
  }
  if(modelPage==="workflows"){view.append(heading(tr("Model workflows","عملیات مدل"),tr("Record and test actions for this model only.","عملیات اختصاصی همین مدل را ضبط و تست کنید.")));const input=el("input");input.value=actionName;input.oninput=()=>actionName=input.value;view.append(input,btn(t("Record"),()=>run(t("Recording action…"),async()=>{if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(actionName)||actionName.startsWith("reasoning_"))throw Error(t("Enter an action name"));model=await saveVariant("variant_workflow",{action:actionName,steps:await tools.record(false)})}),"btn wide"));for(const [name,steps] of Object.entries(v.workflows||{})){if(name.startsWith("reasoning_"))continue;const row=el("div","row");row.append(el("span","",name),btn(t("Test"),()=>run(t("Replaying action…"),async()=>{await tools.workflow({steps,value:""});note(t("Action completed"))})),btn(t("Remove"),()=>run(t("Saving settings…"),async()=>{model=await saveVariant("variant_workflow",{action:name,steps:[]})})));view.append(row)}return}
  if(modelPage==="indicators"){indicatorTarget=id;renderCapturedIndicators(view);return}
  if(modelPage==="validation"){
    view.append(heading(tr("Validate & activate","اعتبارسنجی و فعال‌سازی"),tr("WebBridge sends a real test message to the website and checks the received response. Recorded model selection and Thinking presets are tested too.","WebBridge یک پیام آزمایشی واقعی به سایت می‌فرستد و پاسخ دریافت‌شده را بررسی می‌کند. انتخاب مدل و حالت‌های تفکر ضبط‌شده نیز تست می‌شوند.")));
    const card=el("div","setup-card");card.append(el("h3","",ready?(v.availability&&v.availability!=="ready"?tr("✓ Validation passed","✓ اعتبارسنجی موفق"):tr("✓ Ready for API requests","✓ آماده درخواست API")):tr("Validation status","وضعیت اعتبارسنجی")),el("p","sub",t(v.availability||v.status||"draft")),el("p","",count+"/3 "+tr("required elements captured","المان ضروری ثبت شده")));
    if(count!==3)card.append(btn(tr("Capture missing elements","انتخاب المان‌های باقی‌مانده"),()=>go("elements"),"btn primary wide"));
    else card.append(el("p","field-help",tr("Use the green validation button below.","از دکمه سبز اعتبارسنجی در پایین پنل استفاده کنید.")));
    view.append(card);
    for(const item of v.validation||[]){
      const result=el("div","valid "+(item.passed?"ok":"fail"),item.passed?tr("Validation passed","اعتبارسنجی موفق"):item.error||tr("Validation failed","اعتبارسنجی ناموفق"));
      const role=!item.passed&&actionableValidationRole(item.error);
      if(role){
        const label=roles.find(r=>r[0]===role)[1];
        result.append(btn(tr("Re-pick: ","انتخاب دوباره: ")+label,()=>{go("elements");void captureVariantRole(role)}));
      }
      view.append(result);
    }
    if(ready)view.append(el("p","field-help",tr("Use this model ID in API requests:","برای درخواست API از این شناسه استفاده کنید:")),el("code","preset-code",model.name+"/"+id));
    return
  }
  view.append(btn(tr("Back to model setup","بازگشت به راه‌اندازی مدل"),()=>go("overview"),"btn wide"),heading(tr("Profile defaults (advanced)","پیش‌فرض‌های پروفایل (پیشرفته)"),tr("Reuse message controls, conversation settings and new/private chat actions across models. Other profile actions are for the legacy profile API.","المان‌های پیام، تنظیمات گفتگو و عملیات گفتگوی جدید یا خصوصی را بین مدل‌ها مشترک کنید. سایر عملیات پروفایل برای API قدیمی پروفایل هستند.")),el("p","scope-explain",tr("Changes here can invalidate existing model validations. A model-specific mapping or session takes precedence. For one model, use its own Capture and Conversation pages instead.","تغییرات این بخش ممکن است اعتبارسنجی مدل‌های موجود را نامعتبر کند. تنظیم اختصاصی هر مدل اولویت دارد. برای یک مدل، از صفحه المان‌ها و گفتگوی همان مدل استفاده کنید.")));
  const settings=sessionDraft||config();
  const phase=el("div","phase-card");phase.append(el("h3","",t("Page & conversation setup")),el("p","",t("WebBridge detects the current page automatically. You can override the scope if needed.")));
  const phaseRow=el("div","phase-row"),phaseSelect=el("select");for(const [v,optionLabel] of [["auto",t("Automatic (recommended)")],["any",t("Any page")],["home",t("Home")],["chat",t("In chat")]])phaseSelect.append(new Option(optionLabel,v));phaseSelect.value=capturePhase;phaseSelect.disabled=busy;phaseSelect.onchange=()=>capturePhase=phaseSelect.value;phaseRow.append(el("span","sub",t("Capture scope")),phaseSelect);const phaseSummary=el("p","phase-summary",t("Current page")+": "+phaseText(currentPhase()));
  const h=el("input");h.value=settings.home_url;h.placeholder="https://website.example/";h.disabled=busy;h.addEventListener("input",()=>{sessionDraft={...settings,home_url:h.value,strategy:strategy.value,fresh_each_request:fresh.checked,quiet_seconds:Number(quiet.value),strict_completion:strict.checked}});
  phase.append(el("label","",t("Home URL (new empty conversation)")),h);
  const strategy=el("select");for(const [v,optionLabel] of [["current",t("Keep current conversation")],["home",t("Open Home URL")],["button",t("Click New chat / recorded action")],["private",t("Private chat / recorded action")]])strategy.append(new Option(optionLabel,v));strategy.value=settings.strategy;strategy.disabled=busy;phase.append(el("label","",t("Fresh chat strategy")),strategy);
  const check=el("div","session-check"),fresh=el("input");fresh.type="checkbox";fresh.checked=settings.fresh_each_request;fresh.disabled=busy;check.append(fresh,el("label","",t("Start fresh for every API request")));phase.append(check);
  const quiet=el("input");quiet.type="number";quiet.min=3;quiet.max=20;quiet.value=String(settings.quiet_seconds);quiet.disabled=busy;phase.append(el("label","",t("Quiet time fallback (seconds)")),quiet);
  const strictRow=el("div","session-check"),strict=el("input");strict.type="checkbox";strict.checked=!!settings.strict_completion;strict.disabled=busy;strictRow.append(strict,el("label","",t("Require Stop / Completion signal")));phase.append(strictRow,el("p","sub",t("Enable for sites with long pauses, after mapping the generation controls.")));
  const change=()=>sessionDraft={home_url:h.value,strategy:strategy.value,fresh_each_request:fresh.checked,quiet_seconds:Number(quiet.value),strict_completion:strict.checked};strategy.onchange=change;fresh.onchange=change;quiet.oninput=change;strict.onchange=change;
  phase.append(btn(t("Save conversation settings"),()=>run(t("Saving settings…"),async()=>{change();model=await send("session",{name:model.name,version:model.version,session:sessionDraft});sessionDraft=null;livePhase=null;note(t("Conversation settings saved"))} ),"btn wide"));
  phase.append(el("p","",t("Private uses the site's own control. Capture a Private mode indicator to verify it. This does not change browser privacy settings.")));
  const required=roles.filter(r=>r[2]&&model.elements[r[0]]).length;
  const pr=el("div","progress"),bar=el("span");bar.style.width=(required/3*100)+"%";pr.append(bar);view.append(el("h3","",t("Required elements")),phaseRow,phaseSummary,pr,el("p","",formatNum(required)+t(" of 3 required elements captured · Select a row to inspect hints.")),el("p","step-guide",t(required===3?"Ready to validate":"Capture the three required elements first.")));
  const quick=el("div","row");quick.style.marginTop="8px";
  quick.append(btn(t("Test all"),async()=>{if(busy)return;let count=0;for(const [r] of roles){if(!model.elements[r])continue;try{const x=await tools.testLocator(model.elements[r],null,false);results[r]={ok:true,...x};if(!x.scopeMismatch)count++}catch(e){results[r]={ok:false,error:e.message}}}note(t("Matching elements in current scope")+": "+formatNum(count));render()}),btn(t("Reload"),()=>run(t("Refreshing model…"),refresh)),btn(t("Change model"),()=>{model=null;ruleDraft=null;activeMenu="mapping";results={};render()}));view.append(quick);
  const optional=el("div","optional-elements");
  for(const [role,label,required] of roles){
    const loc=model.elements[role],res=results[role];const card=el("div","element"+(res?.ok===false?" fail":res?.scopeMismatch?" scope-warning":res?.ok?" good":loc?" mapped":""));
    const row=el("div","element-head"),title=el("div");const titleText=el("div","element-title");titleText.append(el("span","dot"),document.createTextNode(label));title.append(titleText,el("div","sub",loc?formatNum(1+(loc.hints?.length||0))+t(" saved locators · ")+[...new Set([loc,...(loc.hints||[])].map(g=>t(g.phase||"any")))].join(" / ")+(res?.scopeMismatch?t(" · Scope mismatch"):res?.ok?t(" · Tested"):res?.ok===false?t(" · Failed"):t(" · Saved")):required?t("Required"):t("Optional")));row.append(title,btn(loc?t("Recapture"):t("Capture"),()=>pick(role),loc?"btn":"btn primary"));card.append(row);
    const actionRole=["send","stop","new_chat","private_chat"].includes(role);
    {
      const options=el("div","detection-row");
      options.append(btn(t("Capture custom control"),()=>pick(role,false,true),"btn"));
      if(loc&&actionRole){
        const mode=ruleSelect([["strict","Strict"],["adaptive","Adaptive"],["high","High sensitivity"]],loc.detection||"strict",value=>run(t("Saving settings…"),async()=>{
          const copy=structuredClone(model.elements[role]);copy.detection=value;await saveElement(role,copy);
          try{results[role]={...await tools.testLocator(copy,null,false),ok:true}}catch(e){results[role]={ok:false,error:e.message}}
        }));
        mode.setAttribute("aria-label",t("Detection sensitivity"));options.append(mode);
      }
      card.append(fold("Element options","options-"+role,options));
      if(actionRole&&loc&&(loc.detection||"strict")!=="strict"){
        card.append(el("p","sub",loc.signature?t("Uses saved control identity and surrounding structure. Ambiguous matches are rejected."):t("Recapture once to save an adaptive signature. Stable attributes can already match across tag changes.")));
      }
    }
    if(loc){
     const controls=el("div","row");controls.append(btn(t("Test"),()=>test(role)),btn(t("+ Hint"),()=>pick(role,true)),btn(t("+ Custom hint"),()=>pick(role,true,true)),btn(openGroups.has(role)?t("Hide hints"):t("Hints"),()=>{openGroups.has(role)?openGroups.delete(role):openGroups.add(role);render()}));card.append(controls);
     if(res)showResult(role,res,card);
     const deleteRow=el("div","mapping-delete");deleteRow.append(btn(t("Delete element"),()=>{if(confirm(t("Remove all locators for ")+label+"?"))void run(t("Removing element…"),()=>saveElement(role,null))},"btn danger-link"));card.append(deleteRow);
     if(role==="reasoning")card.append(el("p","sub",t("Capture only the visible reasoning text, not the entire chat turn. Optional if the site exposes recognizable reasoning elements.")));
     if(role==="stop")card.append(el("p","sub",t("Recognizable Stop controls are detected automatically. Map the actual Stop button while generating if needed.")));
     if(role==="response")card.append(el("p","sub",t("Select the complete assistant text. Use ↑ / ↓ while capturing to adjust the container.")));
     if(openGroups.has(role)){
      [loc,...(loc.hints||[])].forEach((group,i)=>{
       const g=el("div","group"),top=el("div","group-top");top.append(el("span","",(i?t("Hint ")+i:t("Primary locator"))+" · "+t(group.phase||"any")),btn(t("Test"),()=>test(role,i)));g.append(top);
       const scopeRow=el("div","group-scope"),select=el("select");for(const value of ["any","home","chat"])select.append(new Option(t(value),value));select.value=group.phase||"any";select.disabled=busy;select.setAttribute("aria-label",t("Saved scope"));select.onchange=()=>setScope(role,i,select.value);scopeRow.append(el("span","",t("Saved scope")),select);g.append(scopeRow);
       const details=el("details","selector-details");details.append(el("summary","",t("Technical selectors")),el("code","",group.selectors.join("\n")));g.append(details);if(group.expected_text)g.append(el("p","sub",t("Expected text: ")+group.expected_text));
       if(!i&&loc.hints?.length){g.append(btn(t("Remove primary"),()=>{if(!confirm(t("Remove primary and promote first alternative?")))return;void run(t("Saving hints…"),async()=>{const copy=structuredClone(model.elements[role]),h=copy.hints.shift();await saveElement(role,{...h,role,detection:copy.detection||"strict",hints:copy.hints})})},"btn danger-link"))}
       if(i){const r=el("div","row");r.append(btn(t("Promote"),()=>changeHint(role,i,"primary")),btn("↑",()=>changeHint(role,i,"up")),btn(t("Remove"),()=>changeHint(role,i,"remove")));g.append(r)}card.append(g)
      });

     }
    }
    (required?view:optional).append(card)
  }
  const workflow=el("div","section");
  workflow.append(el("h3","",t("Reasoning presets")),el("p","",t("Start with the menu closed. Record your clicks, press Finish, then use Test preset to replay them.")));
  workflow.append(el("p","sub",tr("Thinking settings are available in the selected model’s Thinking page.","تنظیمات تفکر در صفحه تفکر مدل انتخاب‌شده قرار دارد.")));
  workflow.append(el("p","sub",t("API parameter: reasoning_effort")),el("code","preset-code",'{"reasoning_effort":"high"}'));
  workflow.append(el("h3","",t("Reusable actions")),el("p","",t("Record website controls without leaving this page. Input values are not stored.")));
  const actionRow=el("div","row"),input=el("input");input.placeholder=t("e.g. thinking_mode");input.value=actionName;input.addEventListener("input",()=>actionName=input.value);input.disabled=busy;
  actionRow.append(input,btn(t("Record"),()=>run(t("Recording action…"),async()=>{
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(actionName))throw Error(t("Enter an action name"));
    const steps=await tools.record(actionName.startsWith("reasoning_"));model=await send("workflow",{name:model.name,version:model.version,action:actionName,steps});note(t("Recorded ")+steps.length+t(" steps"));
  })));actionRow.append(btn(t("Capture custom control"),()=>run(t("Recording action…"),async()=>{
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(actionName))throw Error(t("Enter an action name"));
    const steps=await tools.record(actionName.startsWith("reasoning_"),true);model=await send("workflow",{name:model.name,version:model.version,action:actionName,steps});note(t("Recorded ")+steps.length+t(" steps"));
  })));workflow.append(actionRow);
  const val=el("input");val.placeholder=t("Optional replay input");val.value=actionValue;val.addEventListener("input",()=>actionValue=val.value);val.disabled=busy;workflow.append(val);
  for(const [name,steps] of Object.entries(model.workflows||{})){const r=el("div","actionrow");r.append(el("span","",name+" · "+steps.length+t(" steps")),btn(t("Run"),()=>run(t("Replaying action…"),async()=>{await tools.workflow({steps,value:actionValue,reasoning_preset:name.startsWith("reasoning_")});note(t("Action completed"))})));workflow.append(r)}
  const validation=el("div","section");validation.append(el("h3","",tr("Legacy profile API validation","اعتبارسنجی API قدیمی پروفایل")),el("p","",t("Runs two real website messages and checks streamed output. Use a disposable conversation.")));
  const validate=btn(t("Run validation"),()=>{if(!confirm(t("Send two validation messages to this website?")))return;void run("Validating PING / PONG…",async()=>{validationRequest=true;try{model=await send("validate",{name:model.name,version:model.version})}finally{validationRequest=false}note(model.status==="ready"?t("Model ready for API calls"):t("Validation failed. Review results."),model.status!=="ready")})},"btn primary wide");validate.disabled=busy||required!==3;validation.append(validate);
  for(const v of model.validation||[]){validation.append(el("div","valid "+(v.passed?"ok":"fail"),(v.passed?"✓ ":"× ")+v.expected+" · "+(v.error?error(v.error):(v.actual||t("No response")))+(Number.isFinite(v.duration_ms)?" · "+(v.duration_ms/1000).toLocaleString(WB_I18N.lang==="fa"?"fa-IR":"en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" "+(WB_I18N.lang==="fa"?t("seconds short"):"s"):"")))}view.append(fold(tr("Legacy API validation","اعتبارسنجی API قدیمی"),"legacy-validation",validation),fold("Optional elements","optional",optional),fold("Advanced conversation settings","conversation",phase),fold("Advanced actions","actions",workflow));
 }
 $("close").onclick=()=>{frameSend("close").catch(e=>note(e.message,true))};
 $("min").onclick=()=>{panel.classList.toggle("collapsed");$("min").textContent=panel.classList.contains("collapsed")?"+":"−"};
 const drag=panel.querySelector("header");let start=null;
 drag.addEventListener("pointerdown",e=>{if(e.target.closest("button"))return;start={x:e.screenX,y:e.screenY};drag.setPointerCapture(e.pointerId)});
 drag.addEventListener("pointermove",e=>{if(!start)return;const dx=e.screenX-start.x,dy=e.screenY-start.y;start={x:e.screenX,y:e.screenY};frameSend("move",{dx,dy}).catch(()=>{})});
 drag.addEventListener("pointerup",()=>start=null);drag.addEventListener("pointercancel",()=>start=null);
 let resizeTimer;
 function resize(){clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{
   const header=panel.querySelector("header"),body=panel.querySelector(".body"),footer=panel.querySelector(".footer");
   const height=panel.classList.contains("collapsed")?header.offsetHeight+2:header.offsetHeight+body.scrollHeight+footer.offsetHeight+$("operation").offsetHeight+$("setupAction").offsetHeight+2;
   frameSend("resize",{height}).catch(()=>{});
 },60)}
 const ro=new ResizeObserver(resize);ro.observe(panel);ro.observe($("view"));ro.observe($("setupAction"));ro.observe($("operation"));ro.observe($("notice"));ro.observe($("busy"));
 resize();
 async function show(){panel.classList.remove("collapsed");$("min").textContent="−";if(!busy)await run(t("Loading models…"),refresh)}
 globalThis.__wbStudio={show};
 show().catch(e=>note(e.message,true));
 frameSend("frame_ready").catch(e=>note(e.message,true));
})();
