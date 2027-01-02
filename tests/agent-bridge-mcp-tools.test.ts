import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAgentRelayTools } from "../packages/agent-bridge/mcp-tools.js";

const relayTestHome = vi.hoisted(() => ({ path: "" }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => relayTestHome.path };
});

let temporaryHome = "";

function createPrivateCredentialTree() {
  temporaryHome = mkdtempSync(join(tmpdir(), "mahfal-mcp-credentials-"));
  const configDirectory = join(temporaryHome, ".config");
  const credentialDirectory = join(configDirectory, "mahfal-tools");
  mkdirSync(credentialDirectory, { recursive: true, mode: 0o700 });
  chmodSync(configDirectory, 0o700);
  chmodSync(credentialDirectory, 0o700);
  for (const filename of ["pocketagent-token", "device-token"]) {
    const path = join(credentialDirectory, filename);
    writeFileSync(path, "test-relay-token-value-01234567890123456789", { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  relayTestHome.path = temporaryHome;
  return { home: temporaryHome, configDirectory, credentialDirectory };
}

afterEach(() => {
  if (temporaryHome) rmSync(temporaryHome, { recursive: true, force: true });
  temporaryHome = "";
  relayTestHome.path = "";
});

describe("MAHFAL Agent Relay MCP tools", () => {
  function setup() {
    const registered = new Map<string, { config: unknown; handler: (args: any) => Promise<unknown> }>();
    const server = {
      registerTool(name: string, config: unknown, handler: (args: any) => Promise<unknown>) {
        registered.set(name, { config, handler });
      }
    } as unknown as McpServer;
    const calls: Array<{ method: string; args: unknown }> = [];
    const fake = {
      async createJob(args: unknown) {
        calls.push({ method: "createJob", args });
        return { job: { id: "7b4c7b5b-0f20-4d7d-9c5b-6bda7a6d7f21", status: "queued" } };
      },
      async listJobs(limit: number) {
        calls.push({ method: "listJobs", args: limit });
        return { jobs: [] };
      },
      async getJob(id: string) {
        calls.push({ method: "getJob", args: id });
        return { job: { id, status: "running" }, approvals: [] };
      },
      async listDevices() {
        calls.push({ method: "listDevices", args: null });
        return { devices: [{ id: "device-1", label: "Termux" }] };
      },
      async decideApproval(id: string, decision: string) {
        calls.push({ method: "decideApproval", args: { id, decision } });
        return { approval: { id, status: decision } };
      }
    };
    registerAgentRelayTools(server, { createClient: () => fake as never });
    return { registered, calls };
  }

  function setupDefaultClient() {
    const registered = new Map<string, { config: unknown; handler: (args: any) => Promise<unknown> }>();
    const server = {
      registerTool(name: string, config: unknown, handler: (args: any) => Promise<unknown>) {
        registered.set(name, { config, handler });
      }
    } as unknown as McpServer;
    registerAgentRelayTools(server);
    return registered;
  }

  it("registers the five relay operations", () => {
    const { registered } = setup();
    expect([...registered.keys()]).toEqual([
      "mahfal_agent_submit_job",
      "mahfal_agent_get_job",
      "mahfal_agent_list_jobs",
      "mahfal_agent_list_devices",
      "mahfal_agent_decide_approval"
    ]);
  });

  it("submits only the fixed ChatGPT agent identity", async () => {
    const { registered, calls } = setup();
    const tool = registered.get("mahfal_agent_submit_job")!;
    await tool.handler({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "packages/core/registry.ts" }
    });
    expect(calls[0]).toEqual({
      method: "createJob",
      args: {
        kind: "inspect",
        workspace: "mahfal-tools",
        payload: { file_path: "packages/core/registry.ts" },
        agent_id: "chatgpt"
      }
    });
  });

  it("rejects path traversal, invalid workspace operations, and unexpected payload fields before enqueue", async () => {
    const { registered, calls } = setup();
    const tool = registered.get("mahfal_agent_submit_job")!;
    await expect(tool.handler({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "../.env" }
    })).rejects.toThrow(/permitted relative file_path/);
    await expect(tool.handler({
      kind: "build",
      workspace: "mahfal-ai",
      payload: {}
    })).rejects.toThrow(/restricted to the mahfal-tools workspace/);
    await expect(tool.handler({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: { command: "id" }
    })).rejects.toThrow(/exactly/);
    expect(calls).toHaveLength(0);
  });

  it("exposes job lookup, listing, devices, and approval decisions", async () => {
    const { registered, calls } = setup();
    await registered.get("mahfal_agent_get_job")!.handler({
      job_id: "7b4c7b5b-0f20-4d7d-9c5b-6bda7a6d7f21"
    });
    await registered.get("mahfal_agent_list_jobs")!.handler({ limit: 5 });
    await registered.get("mahfal_agent_list_devices")!.handler({});
    await registered.get("mahfal_agent_decide_approval")!.handler({
      approval_id: "8b4c7b5b-0f20-4d7d-9c5b-6bda7a6d7f21",
      decision: "rejected"
    });
    expect(calls.map((call) => call.method)).toEqual([
      "getJob", "listJobs", "listDevices", "decideApproval"
    ]);
  });

  it("rejects a symlinked .config parent directory", async () => {
    const { home, configDirectory } = createPrivateCredentialTree();
    const target = join(home, "external-config");
    renameSync(configDirectory, target);
    symlinkSync(target, configDirectory);
    const tool = setupDefaultClient().get("mahfal_agent_list_devices")!;
    await expect(tool.handler({})).rejects.toThrow(/owner-only resources/);
  });

  it("rejects a symlinked mahfal-tools credential directory", async () => {
    const { home, credentialDirectory } = createPrivateCredentialTree();
    const target = join(home, "external-credentials");
    renameSync(credentialDirectory, target);
    symlinkSync(target, credentialDirectory);
    const tool = setupDefaultClient().get("mahfal_agent_list_devices")!;
    await expect(tool.handler({})).rejects.toThrow(/owner-only resources/);
  });

  it("rejects a group/world-accessible .config parent directory", async () => {
    const { configDirectory } = createPrivateCredentialTree();
    chmodSync(configDirectory, 0o755);
    const tool = setupDefaultClient().get("mahfal_agent_list_devices")!;
    await expect(tool.handler({})).rejects.toThrow(/owner-only resources/);
  });

  it("rejects a group/world-accessible mahfal-tools credential directory", async () => {
    const { credentialDirectory } = createPrivateCredentialTree();
    chmodSync(credentialDirectory, 0o755);
    const tool = setupDefaultClient().get("mahfal_agent_list_devices")!;
    await expect(tool.handler({})).rejects.toThrow(/owner-only resources/);
  });
});
