import {describe,expect,it} from "vitest";
import manifest from "../tools/data/json-cleaner/manifest.json" with {type:"json"};
import {handleJsonCleaner} from "../tools/data/json-cleaner/handler.js";
import {runTool} from "../packages/core/runner.js";
import type {ToolManifest} from "../packages/core/types.js";
const tool={manifest:manifest as ToolManifest,handler:handleJsonCleaner};
describe("json-cleaner",()=>{it("pretty prints valid JSON",async()=>{const r=await runTool(tool,{data:'{"a":1}',operation:"pretty"});expect(r.result).toMatchObject({valid:true,result:'{\n  "a": 1\n}'});});
it("returns structured parse error",async()=>{const r=await runTool(tool,{data:"{bad"});expect(r.result).toMatchObject({valid:false,result:""});});
it("rejects unexpected input properties",async()=>{await expect(runTool(tool,{data:"{}",unsafe:true})).rejects.toThrow();});});
