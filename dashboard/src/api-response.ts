export async function readApiJson(response:Response){
 const type=response.headers.get("content-type")||"";
 if(!type.toLowerCase().includes("json"))throw Error(`Server returned a non-JSON response (HTTP ${response.status}). Please retry.`);
 try{return await response.json()}catch{throw Error(`Server returned invalid JSON (HTTP ${response.status}). Please retry.`)}
}
