import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PocketAgentRelayClient, type CreateRemoteAgentJob } from "./pocketagent-client.js";

type RelayCreateInput = Omit<CreateRemoteAgentJob, "deviceToken">;
type RelayClient = {
  createJob(input: RelayCreateInput): ReturnType<PocketAgentRelayClient["createJob"]>;
  listJobs(limit?: number): ReturnType<PocketAgentRelayClient["listJobs"]>;
  getJob(id: string): ReturnType<PocketAgentRelayClient["getJob"]>;
  listDevices(): ReturnType<PocketAgentRelayClient["listDevices"]>;
  decideApproval(id: string, decision: "approved" | "rejected"): ReturnType<PocketAgentRelayClient["decideApproval"]>;
};

type ToolRegistrar = Pick<McpServer, "registerTool">;

export interface AgentRelayToolOptions {
  createClient?: () => RelayClient;
}

const AGENT_ID = "chatgpt";
const WORKSPACES = ["mahfal-tools", "mahfal-ai"] as const;
const JOB_KINDS = ["inspect", "edit", "test", "build", "diagnose"] as const;

function readPrivateSecret(filename: string): string {
  const configDirectory = resolve(homedir(), ".config");
  const directory = resolve(configDirectory, "mahfal-tools");
  const path = resolve(directory, filename);
  let configInfo;
  let directoryInfo;
  let info;
  try {
    configInfo = lstatSync(configDirectory);
    directoryInfo = lstatSync(directory);
    info = lstatSync(path);
  } catch {
    throw new Error(`Required private relay credential file or directory is missing: ${filename}.`);
  }
  const privateDirectory = (value: typeof configInfo) =>
    value.isDirectory() && !value.isSymbolicLink() && (value.mode & 0o077) === 0;
  if (!privateDirectory(configInfo) || !privateDirectory(directoryInfo) ||
      !info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    throw new Error("Relay credential directories and files must be regular, owner-only resources.");
  }
  const value = readFileSync(path, "utf8").trim();
  if (value.length < 32 || value.length > 256 || /\s/.test(value)) {
    throw new Error(`Relay credential file ${filename} contains an invalid token.`);
  }
  return value;
}

function defaultClient(): RelayClient {
  const pocketAgentToken = readPrivateSecret("pocketagent-token");
  const deviceToken = readPrivateSecret("device-token");
  const client = new PocketAgentRelayClient({ pocketAgentToken });
  return {
    createJob: (input) => client.createJob({ ...input, deviceToken }),
    listJobs: (limit) => client.listJobs(limit),
    getJob: (id) => client.getJob(id),
    listDevices: () => client.listDevices(),
    decideApproval: (id, decision) => client.decideApproval(id, decision)
  };
}

function validatePayload(kind: typeof JOB_KINDS[number], payload: Record<string, unknown>) {
  const keys = Object.keys(payload).sort();
  const requireKeys = (expected: string[]) => {
    if (keys.join(",") !== [...expected].sort().join(",")) {
      throw new Error(`Payload for ${kind} must contain exactly: ${expected.join(", ") || "(no fields)"}.`);
    }
  };
  const validPath = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    value.split("/").every((part) =>
      part.length > 0 &&
      part !== "." &&
      part !== ".." &&
      !part.startsWith(".") &&
      ![".git", ".env", ".ssh", ".gnupg", "node_modules", "__pycache__", "venv", ".venv", "secrets", "credentials", "backups", "models", "data", "logs"].includes(part.toLowerCase())
    );

  switch (kind) {
    case "inspect":
      requireKeys(["file_path"]);
      if (!validPath(payload.file_path)) throw new Error("inspect requires a permitted relative file_path.");
      break;
    case "edit":
      requireKeys(["file_path", "content", "mode"]);
      if (!validPath(payload.file_path) ||
          typeof payload.content !== "string" ||
          payload.content.includes("\0") ||
          Buffer.byteLength(payload.content, "utf8") > 128 * 1024 ||
          (payload.mode !== "create" && payload.mode !== "replace")) {
        throw new Error("edit requires a permitted file_path, content up to 128 KB, and create or replace mode.");
      }
      break;
    case "test":
      requireKeys(["suite"]);
      if (payload.suite !== "all" && payload.suite !== "agent-bridge") {
        throw new Error("test suite must be all or agent-bridge.");
      }
      break;
    case "build":
    case "diagnose":
      requireKeys([]);
      break;
  }
}

function result(value: unknown) {
  const structuredContent = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : { value };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent
  };
}

/**
 * Registers ChatGPT-facing tools for the existing hosted Agent Relay.
 * Relay and device credentials remain local to the MCP host and are never
 * returned in tool results.
 */
export function registerAgentRelayTools(
  server: ToolRegistrar,
  options: AgentRelayToolOptions = {}
): void {
  const client = () => (options.createClient ?? defaultClient)();

  server.registerTool(
    "mahfal_agent_submit_job",
    {
      title: "Submit MAHFAL Agent Job",
      description: "Queue one fixed inspect, edit, diagnose, test, or build operation for an authorized MAHFAL Termux workspace. Returns a job ID; use mahfal_agent_get_job to check progress. Payloads are validated and are never shell commands.",
      inputSchema: {
        kind: z.enum(JOB_KINDS),
        workspace: z.enum(WORKSPACES),
        payload: z.record(z.string(), z.unknown())
      }
    },
    async ({ kind, workspace, payload }) => {
      if ((kind === "test" || kind === "build") && workspace !== "mahfal-tools") {
        throw new Error("Tests and builds are currently restricted to the mahfal-tools workspace.");
      }
      validatePayload(kind, payload);
      const response = await client().createJob({
        kind,
        workspace,
        payload,
        agent_id: AGENT_ID
      });
      return result(response);
    }
  );

  server.registerTool(
    "mahfal_agent_get_job",
    {
      title: "Get MAHFAL Agent Job",
      description: "Retrieve the current status, result, error, and approval records for a MAHFAL hosted relay job.",
      inputSchema: { job_id: z.string().uuid() }
    },
    async ({ job_id }) => result(await client().getJob(job_id))
  );

  server.registerTool(
    "mahfal_agent_list_jobs",
    {
      title: "List MAHFAL Agent Jobs",
      description: "List recent jobs submitted by the configured ChatGPT integration credential.",
      inputSchema: { limit: z.number().int().min(1).max(50).default(20) }
    },
    async ({ limit }) => result(await client().listJobs(limit))
  );

  server.registerTool(
    "mahfal_agent_list_devices",
    {
      title: "List MAHFAL Authorized Devices",
      description: "List devices paired with the configured MAHFAL relay credential. Device tokens are never returned.",
      inputSchema: {}
    },
    async () => result(await client().listDevices())
  );

  server.registerTool(
    "mahfal_agent_decide_approval",
    {
      title: "Decide MAHFAL Agent Approval",
      description: "Approve or reject a pending approval requested by the Termux worker. Only call this after the user has explicitly authorized the exact action described by that approval.",
      inputSchema: {
        approval_id: z.string().uuid(),
        decision: z.enum(["approved", "rejected"])
      }
    },
    async ({ approval_id, decision }) =>
      result(await client().decideApproval(approval_id, decision))
  );
}
