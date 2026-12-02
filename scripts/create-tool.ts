import {mkdir,writeFile} from "node:fs/promises";import {resolve} from "node:path";
function arg(name:string){const i=process.argv.indexOf(`--${name}`);return i>=0?process.argv[i+1]:undefined;}
const name=arg("name"),category=arg("category")??"general",description=arg("description")??"Describe what this tool does.";
if(!name||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)){console.error("Usage: npm run scaffold -- --name my-tool [--category data] [--description 'One line']");process.exit(1);}
const dir=resolve("tools",category,name);await mkdir(dir,{recursive:true});
const manifest={name,version:"1.0.0",description,category,mode:"sync",timeout_ms:5000,input_schema:{type:"object",properties:{},required:[],additionalProperties:false},output_schema:{type:"object",properties:{},required:[],additionalProperties:false}};
await writeFile(resolve(dir,"manifest.json"),JSON.stringify(manifest,null,2)+"\n");
await writeFile(resolve(dir,"handler.ts"),'import type { ToolContext } from "../../../packages/core/types.js";\n\nexport function handle(input: unknown, context: ToolContext) {\n  // TODO: implement deterministic tool logic.\n  return {};\n}\n');
await writeFile(resolve(dir,"GUIDE.md"),`# ${name}\n\n${description}\n\nDocument inputs, outputs, limits, and examples here.\n`);
console.log(`Created ${dir}`);console.log("Next: add the tool to packages/core/registry.ts and add tests.");
