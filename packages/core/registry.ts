import type {ToolDefinition,ToolManifest} from "./types.js";
import jsonManifest from "../../tools/data/json-cleaner/manifest.json" with {type:"json"};
import {handleJsonCleaner} from "../../tools/data/json-cleaner/handler.js";
import circleCiManifest from "../../tools/ci/circleci-inspector/manifest.json" with {type:"json"};
import {handleCircleCiInspector} from "../../tools/ci/circleci-inspector/handler.js";

const tools:Record<string,ToolDefinition>={
  "json-cleaner":{manifest:jsonManifest as ToolManifest,handler:handleJsonCleaner},
  "circleci-inspector":{manifest:circleCiManifest as ToolManifest,handler:handleCircleCiInspector}
};
export function getTool(name:string){return tools[name];}
export function listTools(){return Object.values(tools).map(({manifest})=>({name:manifest.name,description:manifest.description,category:manifest.category,version:manifest.version}));}
