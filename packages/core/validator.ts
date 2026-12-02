import Ajv,{type ValidateFunction} from "ajv";
import type {ToolManifest} from "./types.js";
import {ToolError} from "./types.js";
const ajv=new Ajv({allErrors:true,strict:false});
const validators=new Map<string,{input:ValidateFunction;output:ValidateFunction}>();
function getPair(manifest:ToolManifest){const key=manifest.name+"@"+manifest.version;let pair=validators.get(key);if(!pair){pair={input:ajv.compile(manifest.input_schema),output:ajv.compile(manifest.output_schema)};validators.set(key,pair);}return pair;}
export function validateToolInput(manifest:ToolManifest,input:unknown){const v=getPair(manifest).input;if(!v(input))throw new ToolError("INVALID_INPUT","Input does not match the tool schema.",400,v.errors);}
export function validateToolOutput(manifest:ToolManifest,output:unknown){const v=getPair(manifest).output;if(!v(output))throw new ToolError("INVALID_OUTPUT","Tool returned data that violates its output schema.",500,v.errors);}
