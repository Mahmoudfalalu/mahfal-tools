import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {z} from "zod";
import {getTool} from "../../../packages/core/registry.js";
import {runTool} from "../../../packages/core/runner.js";

const operations=[
  "list_pipelines",
  "get_pipeline",
  "list_pipeline_workflows",
  "list_workflow_jobs",
  "get_job",
  "get_tests",
  "list_artifacts",
  "get_artifact"
] as const;

export function createMcpServer(){
  const server=new McpServer({name:"mahfal-tools",version:"0.2.0"});

  server.registerTool("json-cleaner",{
    title:"JSON Cleaner",
    description:"Validate, format, minify, and optionally sort JSON.",
    inputSchema:{
      data:z.string().min(1).max(1_000_000),
      operation:z.enum(["validate","pretty","minify"]).optional(),
      sort_keys:z.boolean().optional()
    }
  },async(args)=>{
    const tool=getTool("json-cleaner");
    if(!tool)throw new Error("Tool is not registered.");
    const result=await runTool(tool,args);
    return {content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result as Record<string,unknown>};
  });

  server.registerTool("circleci-inspector",{
    title:"CircleCI Read-Only Inspector",
    description:"Read CircleCI pipelines, workflows, jobs, test failures and artifact metadata. This tool only sends GET requests and never triggers or changes builds.",
    inputSchema:{
      operation:z.enum(operations),
      project_slug:z.string().min(5).max(256).optional(),
      pipeline_id:z.string().min(1).max(256).optional(),
      workflow_id:z.string().min(1).max(256).optional(),
      job_id:z.string().min(1).max(256).optional(),
      job_number:z.number().int().positive().optional(),
      page_token:z.string().max(2048).optional(),
      artifact_url:z.string().url().max(2048).optional()
    }
  },async(args)=>{
    const tool=getTool("circleci-inspector");
    if(!tool)throw new Error("CircleCI inspector is not registered.");
    const result=await runTool(tool,args);
    return {content:[{type:"text",text:JSON.stringify(result)}],structuredContent:result as Record<string,unknown>};
  });

  return server;
}
