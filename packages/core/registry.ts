import type {ToolDefinition,ToolManifest} from "./types.js";
import { validateManifest } from "./manifest-validator.js";
import { generatedTools } from "../../tools/registry.generated.js";
import manifest from "../../tools/data/json-cleaner/manifest.json" with {type:"json"};
import {handleJsonCleaner} from "../../tools/data/json-cleaner/handler.js";
import dnsManifest from "../../tools/network/dns-lookup/manifest.json" with {type:"json"};
import {handleDnsLookup} from "../../tools/network/dns-lookup/handler.js";
import hashManifest from "../../tools/security/hash-generator/manifest.json" with {type:"json"};
import {handleHashGenerator} from "../../tools/security/hash-generator/handler.js";
import workspaceListManifest from "../../tools/developer/workspace-list/manifest.json" with {type:"json"};
import {handleWorkspaceList} from "../../tools/developer/workspace-list/handler.js";
import fileReadManifest from "../../tools/developer/file-read/manifest.json" with {type:"json"};
import {handleFileRead} from "../../tools/developer/file-read/handler.js";
import gitStatusManifest from "../../tools/developer/git-status/manifest.json" with {type:"json"};
import {handleGitStatus} from "../../tools/developer/git-status/handler.js";
import circleCiManifest from "../../tools/ci/circleci-inspector/manifest.json" with {type:"json"};
import {handleCircleCiInspector} from "../../tools/ci/circleci-inspector/handler.js";
import diagnosticsManifest from "../../tools/ci/circleci-diagnostics/manifest.json" with {type:"json"};
import {handleCircleCiDiagnostics} from "../../tools/ci/circleci-diagnostics/handler.js";
const tools:Record<string,ToolDefinition>={"json-cleaner":{manifest:manifest as ToolManifest,handler:handleJsonCleaner},
"dns-lookup": {
  manifest: dnsManifest as ToolManifest,
  handler: handleDnsLookup
},
"hash-generator": {
  manifest: hashManifest as ToolManifest,
  handler: handleHashGenerator
},
"workspace-list": {
  manifest: workspaceListManifest as ToolManifest,
  handler: handleWorkspaceList
},
"file-read": {
  manifest: fileReadManifest as ToolManifest,
  handler: handleFileRead
},
"git-status": {
  manifest: gitStatusManifest as ToolManifest,
  handler: handleGitStatus
},
"circleci-inspector": {
  manifest: circleCiManifest as ToolManifest,
  handler: handleCircleCiInspector
},
"circleci-diagnostics": {
  manifest: diagnosticsManifest as ToolManifest,
  handler: handleCircleCiDiagnostics
}
};

for (const generatedTool of generatedTools) {
  const name = generatedTool.manifest.name;

  if (tools[name]) {
    throw new Error(`Duplicate tool registration: "${name}".`);
  }

  tools[name] = generatedTool;
}

for (const [name, tool] of Object.entries(tools)) {
  const report = validateManifest(tool.manifest);

  if (!report.valid) {
    throw new Error(
      `Invalid manifest for registered tool "${name}": ` +
      report.errors.map(error => `${error.path}: ${error.message}`).join("; ")
    );
  }

  if (tool.manifest.name !== name) {
    throw new Error(
      `Registry key "${name}" does not match manifest name "${tool.manifest.name}".`
    );
  }
}

export function getTool(name:string){return tools[name];}
export function listTools(){return Object.values(tools).map(({manifest})=>({name:manifest.name,description:manifest.description,category:manifest.category,version:manifest.version}));}
