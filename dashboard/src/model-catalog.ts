export type WorkflowMap=Record<string,{operation:string}[]>;
export type VariantView={status:string;availability?:string;validation_status?:string;validated_version?:number;revision?:number;validated_revision?:number;activation_mode?:string;workflows?:WorkflowMap;validation?:{expected:string;actual?:string;passed:boolean;error?:string;stream_events?:number}[]};
export type CatalogProfile={name:string;status:string;availability?:string;validation_status?:string;version?:number;client_id:string;url:string;workflows?:WorkflowMap;variants?:Record<string,VariantView>};
export const configuredEfforts=(w?:WorkflowMap)=>["none","minimal","low","medium","high","xhigh"].filter(e=>!!w?.["reasoning_"+e]?.length);
export function variantValidated(p:CatalogProfile,v:VariantView){return (v.validation_status??v.status)==="ready"&&v.validated_version===p.version&&(v.revision??0)===(v.validated_revision??0)}
export function profileDisplayStatus(p:CatalogProfile){
 if(p.status==="ready"||Object.values(p.variants||{}).some(v=>variantValidated(p,v)&&(v.availability??v.status)==="ready"))return "ready";
 if(Object.values(p.variants||{}).some(v=>v.status==="validating"))return "validating";
 const valid=Object.values(p.variants||{}).filter(v=>variantValidated(p,v));
 return valid.length?(valid[0].availability??valid[0].status):p.status;
}
export function modelCatalog<T extends CatalogProfile>(profiles:T[]){
 return profiles.flatMap(p=>{
  const variants=Object.entries(p.variants||{}).filter(([,v])=>variantValidated(p,v));
  const result=variants.map(([id,v])=>({...p,name:p.name+"/"+id,label:p.name===id||id==="default"?p.name:p.name+" · "+id,status:v.availability??v.status,workflows:v.workflows||{},family:p.name+"/"+id,profileName:p.name}));
  if((p.validation_status??p.status)==="ready"){
   const defaults=variants.filter(([,v])=>v.activation_mode==="default");
   result.push({...p,workflows:p.workflows||{},label:p.name, family:defaults.length===1?p.name+"/"+defaults[0][0]:p.name,profileName:p.name});
  }
  return result;
 });
}
export function canonicalCatalog<T extends CatalogProfile>(profiles:T[],retain:string[]=[]){
 const all=modelCatalog(profiles);
 // Existing legacy assignments remain executable. Prefer the validated named
 // model for new choices; never manufacture a second nested variant ID.
 return all.filter(m=>retain.includes(m.name)||!all.some(v=>v.family===m.family&&v.name!==m.name&&(retain.includes(v.name)||v.name.includes("/")&&!m.name.includes("/"))));
}
