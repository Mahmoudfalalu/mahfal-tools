import "dotenv/config";
import {timingSafeEqual} from "node:crypto";
import express,{type Request,type Response} from "express";
import cors from "cors";
import {getTool,listTools} from "../../../packages/core/registry.js";
import {runTool} from "../../../packages/core/runner.js";
import {ToolError} from "../../../packages/core/types.js";

const app=express();app.use(cors());app.use(express.json({limit:"1mb"}));
app.get("/health",(_req,res)=>res.json({status:"ok",service:"mahfal-tools-api"}));
app.get("/api/tools",(_req,res)=>res.json({tools:listTools()}));

function authorizeCircleCiRequest(req:Request,res:Response):boolean{
  const expected=process.env.MAHFAL_MCP_BEARER_TOKEN;
  if(!expected){
    res.status(503).json({error:{code:"AUTH_NOT_CONFIGURED",message:"CircleCI tool access is not configured."}});
    return false;
  }
  const authorization=req.header("authorization")??"";
  if(!authorization.startsWith("Bearer ")){
    res.setHeader("WWW-Authenticate","Bearer");
    res.status(401).json({error:{code:"UNAUTHORIZED",message:"A valid bearer token is required."}});
    return false;
  }
  const supplied=Buffer.from(authorization.slice(7));
  const expectedBytes=Buffer.from(expected);
  if(supplied.length!==expectedBytes.length||!timingSafeEqual(supplied,expectedBytes)){
    res.setHeader("WWW-Authenticate","Bearer");
    res.status(401).json({error:{code:"UNAUTHORIZED",message:"A valid bearer token is required."}});
    return false;
  }
  return true;
}

app.post("/api/tools/:name",async(req,res)=>{
  const tool=getTool(req.params.name);
  if(!tool)return res.status(404).json({error:{code:"TOOL_NOT_FOUND",message:"Unknown tool."}});
  if(req.params.name==="circleci-inspector"&&!authorizeCircleCiRequest(req,res))return;
  try{return res.json(await runTool(tool,req.body));}catch(error){const e=error instanceof ToolError?error:new ToolError("INTERNAL_ERROR","Unexpected server error.",500);return res.status(e.statusCode).json({error:{code:e.code,message:e.message,details:e.details}});}
});
const port=Number(process.env.PORT??8787);app.listen(port,"0.0.0.0",()=>console.log(`MAHFAL Tools API listening on http://localhost:${port}`));
