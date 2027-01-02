import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { PocketAgentRelayClient, type CreateRemoteAgentJob } from "./pocketagent-client.js";

export type RelayConsoleJobInput = Omit<CreateRemoteAgentJob, "deviceToken" | "agent_id">;

export type AgentRelayConsoleClient = {
  createJob(input: RelayConsoleJobInput): ReturnType<PocketAgentRelayClient["createJob"]>;
  listJobs(limit?: number): ReturnType<PocketAgentRelayClient["listJobs"]>;
  getJob(id: string): ReturnType<PocketAgentRelayClient["getJob"]>;
  listDevices(): ReturnType<PocketAgentRelayClient["listDevices"]>;
  decideApproval(id: string, decision: "approved" | "rejected"): ReturnType<PocketAgentRelayClient["decideApproval"]>;
};

const AGENT_ID = "chatgpt";
const WORKSPACES = ["mahfal-tools", "mahfal-ai"] as const;
const JOB_KINDS = ["inspect", "edit", "test", "build", "diagnose"] as const;

/** Reject unsafe config and credential directories before opening any secret file. */
export function assertPrivateCredentialDirectories(configDirectory: string, directory: string): void {
  let configInfo;
  let directoryInfo;
  try {
    configInfo = lstatSync(configDirectory);
    directoryInfo = lstatSync(directory);
  } catch {
    throw new Error("Relay credentials are not configured on this host.");
  }
  if (!configInfo.isDirectory() || configInfo.isSymbolicLink() ||
      (configInfo.mode & 0o077) !== 0 ||
      !directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() ||
      (directoryInfo.mode & 0o077) !== 0) {
    throw new Error("Relay credential directories must be regular, owner-only resources.");
  }
}

function readPrivateSecret(filename: string): string {
  const configDirectory = resolve(homedir(), ".config");
  const directory = resolve(configDirectory, "mahfal-tools");
  const path = resolve(directory, filename);
  assertPrivateCredentialDirectories(configDirectory, directory);
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw new Error("Relay credentials are not configured on this host.");
  }
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    throw new Error("Relay credential files must be regular, owner-only resources.");
  }
  const value = readFileSync(path, "utf8").trim();
  if (value.length < 32 || value.length > 256 || value.split("").some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) {
    throw new Error("A relay credential file contains an invalid token.");
  }
  return value;
}

export function createRelayConsoleClient(): AgentRelayConsoleClient {
  const pocketAgentToken = readPrivateSecret("pocketagent-token");
  const deviceToken = readPrivateSecret("device-token");
  const client = new PocketAgentRelayClient({ pocketAgentToken });
  return {
    createJob: (input) => client.createJob({ ...input, agent_id: AGENT_ID, deviceToken }),
    listJobs: (limit) => client.listJobs(limit),
    getJob: (id) => client.getJob(id),
    listDevices: () => client.listDevices(),
    decideApproval: (id, decision) => client.decideApproval(id, decision)
  };
}

function validWorkspace(value: unknown): value is typeof WORKSPACES[number] {
  return typeof value === "string" && (WORKSPACES as readonly string[]).includes(value);
}

function validPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 ||
      value.startsWith("/") || value.includes("\\\\")) return false;
  const blocked = new Set([
    ".git", ".env", ".ssh", ".gnupg", "node_modules", "__pycache__",
    "venv", ".venv", "secrets", "credentials", "backups", "models", "data", "logs"
  ]);
  return value.split("/").every((part) =>
    part.length > 0 && part !== "." && part !== ".." &&
    !part.startsWith(".") && !blocked.has(part.toLowerCase())
  );
}

export function validateRelayConsoleJob(
  value: unknown
): asserts value is { kind: typeof JOB_KINDS[number]; workspace: typeof WORKSPACES[number]; payload: Record<string, unknown> } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("A job object is required.");
  }
  const input = value as Record<string, unknown>;
  if (!(JOB_KINDS as readonly unknown[]).includes(input.kind)) {
    throw new Error("Unsupported job kind.");
  }
  if (!validWorkspace(input.workspace)) {
    throw new Error("Unsupported workspace.");
  }
  if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    throw new Error("A payload object is required.");
  }
  const payload = input.payload as Record<string, unknown>;
  const keys = Object.keys(payload).sort();
  const exact = (expected: string[]) => {
    if (keys.join(",") !== [...expected].sort().join(",")) {
      throw new Error(`Payload for ${String(input.kind)} must contain exactly: ${expected.join(", ") || "(no fields)"}.`);
    }
  };

  switch (input.kind) {
    case "inspect":
      exact(["file_path"]);
      if (!validPath(payload.file_path)) throw new Error("inspect requires a permitted relative file_path.");
      break;
    case "edit":
      exact(["file_path", "content", "mode"]);
      if (!validPath(payload.file_path) || typeof payload.content !== "string" ||
          payload.content.includes(String.fromCharCode(0)) || Buffer.byteLength(payload.content, "utf8") > 128 * 1024 ||
          (payload.mode !== "create" && payload.mode !== "replace")) {
        throw new Error("edit requires a permitted file_path, content up to 128 KB, and create or replace mode.");
      }
      break;
    case "test":
      exact(["suite"]);
      if (payload.suite !== "all" && payload.suite !== "agent-bridge") {
        throw new Error("test suite must be all or agent-bridge.");
      }
      if (input.workspace !== "mahfal-tools") {
        throw new Error("Tests are currently restricted to the mahfal-tools workspace.");
      }
      break;
    case "build":
      exact([]);
      if (input.workspace !== "mahfal-tools") {
        throw new Error("Builds are currently restricted to the mahfal-tools workspace.");
      }
      break;
    case "diagnose":
      exact([]);
      break;
  }
}
