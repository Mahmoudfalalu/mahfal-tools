export type ToolMode = "sync" | "async";
export interface ToolManifest { name:string; version:string; description:string; category:string; mode:ToolMode; timeout_ms:number; input_schema:Record<string,unknown>; output_schema:Record<string,unknown>; }
export interface ToolContext { runId:string; }
export interface ToolDefinition { manifest:ToolManifest; handler:(input:unknown,context:ToolContext)=>Promise<unknown>|unknown; }
export interface RunResult<T=unknown> { run_id:string; tool:string; status:"completed"; result:T; }
export class ToolError extends Error { constructor(public code:string,message:string,public statusCode=400,public details?:unknown){super(message);this.name="ToolError";} }
