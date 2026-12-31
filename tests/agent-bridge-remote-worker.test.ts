import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../packages/core/workspaces.js", () => ({
  getWorkspaceRoot: () => "/virtual/mahfal-tools"
}));
import type { AgentJob } from "../packages/agent-bridge/job-store.js";
import type { RemoteAgentRelayClient, RemoteRelayJob } from "../packages/agent-bridge/remote-client.js";
import { RemoteAgentBridgeWorker } from "../packages/agent-bridge/remote-worker.js";

const directories: string[] = [];

function temporaryStatusPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "mahfal-remote-worker-"));
  directories.push(directory);
  return join(directory, "remote-status.json");
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const job: RemoteRelayJob = {
  id: "8b6d88d4-fab4-49e9-8a4d-2c8dc9c8f08d",
  kind: "diagnose",
  workspace: "mahfal-tools",
  payload: {},
  status: "running",
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  lease_until: new Date(Date.now() + 60_000).toISOString(),
  error: null,
  result: null,
  device_id: "device-1",
  agent_id: "agent-1",
  registry_workspace_id: "workspace-1",
  attempts: 1
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    claim: vi.fn().mockResolvedValue(job),
    authorize: vi.fn().mockResolvedValue(true),
    heartbeat: vi.fn().mockResolvedValue(undefined),
    complete: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
    ...overrides
  } as unknown as RemoteAgentRelayClient;
}

describe("RemoteAgentBridgeWorker", () => {
  it("claims, dispatches, and persists a successful remote result", async () => {
    const client = fakeClient();
    const dispatcher = vi.fn().mockResolvedValue({ summary: "healthy", exit_code: 0 });
    const worker = new RemoteAgentBridgeWorker(
      client,
      dispatcher,
      { statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).toHaveBeenCalledWith(expect.objectContaining({
      id: job.id,
      status: "running",
      workspace: "mahfal-tools"
    }), expect.any(AbortSignal));
    expect(client.complete).toHaveBeenCalledWith(job.id, {
      summary: "healthy", exit_code: 0
    });
    expect(client.fail).not.toHaveBeenCalled();
  });

  it("returns false when the relay queue is empty", async () => {
    const client = fakeClient({ claim: vi.fn().mockResolvedValue(null) });
    const worker = new RemoteAgentBridgeWorker(
      client,
      undefined,
      { statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(false);
    expect(client.complete).not.toHaveBeenCalled();
  });

  it("reports dispatcher errors to the relay", async () => {
    const client = fakeClient();
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => { throw new Error("dispatch denied"); },
      { statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(true);
    expect(client.fail).toHaveBeenCalledWith(job.id, "dispatch denied", {
      dispatch_error: "dispatch denied"
    });
  });

  it("marks nonzero command results as failed", async () => {
    const client = fakeClient();
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => ({ exit_code: 2, stderr: "test failure" }),
      { statusPath: temporaryStatusPath() }
    );

    await worker.runOnce();
    expect(client.fail).toHaveBeenCalledWith(
      job.id, "test failure", { exit_code: 2, stderr: "test failure" }
    );
  });

  it("aborts an in-flight dispatcher when an authorization heartbeat is rejected", async () => {
    const client = fakeClient({
      heartbeat: vi.fn().mockRejectedValue(new Error("Job authorization was revoked."))
    });
    let receivedSignal: AbortSignal | undefined;
    const dispatcher = vi.fn((_job: AgentJob, signal?: AbortSignal) =>
      new Promise(resolve => {
        receivedSignal = signal;
        if (signal?.aborted) {
          resolve({ exit_code: 130, stderr: "cancelled" });
          return;
        }
        signal?.addEventListener("abort", () => {
          resolve({ exit_code: 130, stderr: "cancelled" });
        }, { once: true });
      })
    );
    const worker = new RemoteAgentBridgeWorker(
      client,
      dispatcher,
      { heartbeatIntervalMs: 1_000, statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
    expect(client.complete).not.toHaveBeenCalled();
    expect(client.fail).not.toHaveBeenCalled();
  });

  it("fails closed when hosted authorization is denied", async () => {
    const client = fakeClient({ authorize: vi.fn().mockResolvedValue(false) });
    const dispatcher = vi.fn().mockResolvedValue({});
    const worker = new RemoteAgentBridgeWorker(
      client,
      dispatcher,
      { statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(client.fail).toHaveBeenCalledWith(
      job.id,
      expect.stringContaining("authorization"),
      { authorization_denied: true }
    );
  });

  it("fails closed when remote ownership metadata is absent", async () => {
    const client = fakeClient({
      claim: vi.fn().mockResolvedValue({
        ...job,
        device_id: null,
        agent_id: null,
        registry_workspace_id: null
      })
    });
    const dispatcher = vi.fn().mockResolvedValue({});
    const worker = new RemoteAgentBridgeWorker(
      client,
      dispatcher,
      { statusPath: temporaryStatusPath() }
    );

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(client.fail).toHaveBeenCalledWith(
      job.id,
      expect.stringContaining("authorization"),
      { authorization_denied: true }
    );
  });

  it("does not dispatch or fail a job when hosted authorization is temporarily unavailable", async () => {
    const client = fakeClient({ authorize: vi.fn().mockRejectedValue(new Error("relay unavailable")) });
    const dispatcher = vi.fn().mockResolvedValue({});
    const worker = new RemoteAgentBridgeWorker(
      client,
      dispatcher,
      { statusPath: temporaryStatusPath() }
    );

    await expect(worker.runOnce()).rejects.toThrow("relay unavailable");
    expect(dispatcher).not.toHaveBeenCalled();
    expect(client.fail).not.toHaveBeenCalled();
  });

  it("validates polling and heartbeat intervals", () => {
    const client = fakeClient();
    expect(() => new RemoteAgentBridgeWorker(client, undefined, {
      pollIntervalMs: 500,
      statusPath: temporaryStatusPath()
    })).toThrow("Remote poll interval must be between 1 and 60 seconds.");
    expect(() => new RemoteAgentBridgeWorker(client, undefined, {
      heartbeatIntervalMs: 60_000,
      statusPath: temporaryStatusPath()
    })).toThrow("Remote heartbeat interval must be between 1 and 59 seconds.");
  });
});
