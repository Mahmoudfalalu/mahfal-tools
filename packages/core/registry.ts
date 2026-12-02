import type {ToolDefinition,ToolManifest} from "./types.js";
import manifest from "../../tools/data/json-cleaner/manifest.json" with {type:"json"};
import {handleJsonCleaner} from "../../tools/data/json-cleaner/handler.js";
const tools:Record<string,ToolDefinition>={"json-cleaner":{manifest:manifest as ToolManifest,handler:handleJsonCleaner}};
export function getTool(name:string){return tools[name];}
export function listTools(){return Object.values(tools).map(({manifest})=>({name:manifest.name,description:manifest.description,category:manifest.category,version:manifest.version}));}
