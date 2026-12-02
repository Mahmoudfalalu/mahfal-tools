import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import {z} from "zod";
import {getTool} from "../../../packages/core/registry.js";
import {runTool} from "../../../packages/core/runner.js";
const server=new McpServer({name:"mahfal-tools",version:"0.1.0"});
server.registerTool("json-cleaner",{title:"JSON Cleaner",description:"Validate, format, minify, and optionally sort JSON.",inputSchema:{data:z.string().min(1).max(1_000_000),operation:z.enum(["validate","pretty","minify"]).optional(),sort_keys:z.boolean().optional()}},async(args)=>{const tool=getTool("json-cleaner");if(!tool)throw new Error("Tool is not registered.");const result=await runTool(tool,args);return {content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result as Record<string,unknown>};});
await server.connect(new StdioServerTransport());
