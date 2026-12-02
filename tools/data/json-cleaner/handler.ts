type Input={data:string;operation?:"validate"|"pretty"|"minify";sort_keys?:boolean};
function sortObject(value:unknown):unknown{if(Array.isArray(value))return value.map(sortObject);if(value!==null&&typeof value==="object")return Object.fromEntries(Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,sortObject(v)]));return value;}
export function handleJsonCleaner(raw:unknown){const input=raw as Input;const operation=input.operation??"pretty";let parsed:unknown;
try{parsed=JSON.parse(input.data);}catch(error){return {valid:false,operation,result:"",error:error instanceof Error?error.message:"Invalid JSON"};}
if(input.sort_keys)parsed=sortObject(parsed);
const result=operation==="validate"?"":operation==="minify"?JSON.stringify(parsed):JSON.stringify(parsed,null,2);
return {valid:true,operation,result};
}
