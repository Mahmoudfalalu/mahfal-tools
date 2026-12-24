import "dotenv/config";
import {timingSafeEqual} from "node:crypto";
import express,{type NextFunction,type Request,type Response} from "express";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {createMcpServer} from "../mcp/server.js";

const app=express();
app.use(express.json({limit:"1mb"}));

function requireBearerToken(req:Request,res:Response,next:NextFunction){
  const expected=process.env.MAHFAL_MCP_BEARER_TOKEN;
  if(!expected){
    res.status(503).json({error:{code:"MCP_AUTH_NOT_CONFIGURED",message:"MCP bearer authentication is not configured."}});
    return;
  }
  const authorization=req.header("authorization")??"";
  const prefix="Bearer ";
  if(!authorization.startsWith(prefix)){
    res.setHeader("WWW-Authenticate","Bearer");
    res.status(401).json({error:{code:"UNAUTHORIZED",message:"A valid bearer token is required."}});
    return;
  }
  const supplied=Buffer.from(authorization.slice(prefix.length));
  const expectedBytes=Buffer.from(expected);
  if(supplied.length!==expectedBytes.length||!timingSafeEqual(supplied,expectedBytes)){
    res.setHeader("WWW-Authenticate","Bearer");
    res.status(401).json({error:{code:"UNAUTHORIZED",message:"A valid bearer token is required."}});
    return;
  }
  next();
}

app.get("/health",(_req,res)=>res.json({status:"ok",service:"mahfal-tools-mcp"}));

app.post("/mcp",requireBearerToken,async(req,res)=>{
  const server=createMcpServer();
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
  res.on("close",()=>{
    void transport.close().catch(()=>undefined);
    void server.close().catch(()=>undefined);
  });
  try{
    await server.connect(transport);
    await transport.handleRequest(req,res,req.body);
  }catch{
    if(!res.headersSent){
      res.status(500).json({error:{code:"MCP_REQUEST_FAILED",message:"MCP request could not be completed."}});
    }
    void transport.close().catch(()=>undefined);
    void server.close().catch(()=>undefined);
  }
});

app.get("/mcp",requireBearerToken,(_req,res)=>{
  res.status(405).json({error:{code:"METHOD_NOT_ALLOWED",message:"This stateless MCP endpoint accepts POST requests only."}});
});
app.delete("/mcp",requireBearerToken,(_req,res)=>{
  res.status(405).json({error:{code:"METHOD_NOT_ALLOWED",message:"This stateless MCP endpoint does not use sessions."}});
});

const port=Number(process.env.MCP_PORT??8788);
if(!process.env.MAHFAL_MCP_BEARER_TOKEN){
  throw new Error("MAHFAL_MCP_BEARER_TOKEN must be set before starting the remote MCP server.");
}
app.listen(port,"0.0.0.0",()=>console.log(`MAHFAL Tools MCP HTTP listening on port ${port}`));
