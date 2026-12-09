function matchRule(rule,snap,state){
 const tri=(op,values)=>op==="or"?(values.includes(true)?true:values.includes(null)?null:false):(values.includes(false)?false:values.includes(null)?null:true);
 const negate=(value,not)=>value===null?null:not?!value:value;
 const condition=c=>{
   let v=null;
   if(c.kind==="exists"||c.kind==="missing"){const found=snap?.selectorStates?.[c.selector];if(typeof found==="boolean")v=c.kind==="exists"?found:!found}
   else if(c.kind==="no_response")v=state.elapsed>=(c.seconds||6)*1000&&!state.answer;
   else if(c.kind==="send_failed"||c.kind==="response_failed")v=state.failure===c.kind;
   else if(c.kind==="generating")v=snap?!!(snap.stop||snap.thinking):null;
   else if(c.kind==="response_received")v=!!state.answer;
   return negate(v,c.negate);
 };
 return tri(rule.operator,(rule.groups||[]).map(g=>negate(tri(g.operator,g.conditions.map(condition)),g.negate)))===true;
}

const assert=require("node:assert/strict");
const condition=(kind,selector="",negate=false)=>({kind,selector,negate,seconds:6});
const group=(operator,conditions,negate=false)=>({operator,conditions,negate});
const rule=(operator,groups)=>({operator,groups});
const snap={selectorStates:{present:true,absent:false,bad:null},stop:null,thinking:false};
const state={elapsed:6100,answer:""};
assert.equal(matchRule(rule("and",[group("and",[condition("no_response"),condition("exists","present")]),group("and",[condition("exists","absent")],true)]),snap,state),true);
assert.equal(matchRule(rule("or",[group("and",[condition("exists","absent")]),group("and",[condition("exists","present")])]),snap,state),true);
assert.equal(matchRule(rule("and",[group("or",[condition("exists","absent"),condition("exists","present")])]),snap,state),true);
assert.equal(matchRule(rule("and",[group("and",[condition("missing","bad")])]),snap,state),false);
assert.equal(matchRule(rule("and",[group("and",[condition("exists","bad",true)])]),snap,state),false);
assert.equal(matchRule(rule("and",[group("and",[condition("no_response")])]),snap,{elapsed:5900,answer:""}),false);
assert.equal(matchRule(rule("and",[group("and",[condition("no_response")])]),snap,{elapsed:6100,answer:"hello"}),false);
console.log("7 fallback truth-table checks: PASS");
