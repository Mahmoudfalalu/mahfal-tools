import { describe, expect, it, vi } from "vitest";

vi.mock("../packages/core/workspaces.js", () => ({
  getWorkspaceRoot: () => "/virtual/mahfal-tools"
}));
import type { RemoteAgentRelayClient, RemoteRelayJob } from "../packages/agent-bridge/remote-client.js";
import { RemoteAgentBridgeWorker } from "../packages/agent-bridge/remote-worker.js";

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
    const worker = new RemoteAgentBridgeWorker(client, dispatcher);

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).toHaveBeenCalledWith(expect.objectContaining({
      id: job.id,
      status: "running",
      workspace: "mahfal-tools"
    }));
    expect(client.complete).toHaveBeenCalledWith(job.id, {
      summary: "healthy", exit_code: 0
    });
    expect(client.fail).not.toHaveBeenCalled();
  });

  it("returns false when the relay queue is empty", async () => {
    const client = fakeClient({ claim: vi.fn().mockResolvedValue(null) });
    const worker = new RemoteAgentBridgeWorker(client);

    expect(await worker.runOnce()).toBe(false);
    expect(client.complete).not.toHaveBeenCalled();
  });

  it("reports dispatcher errors to the relay", async () => {
    const client = fakeClient();
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => { throw new Error("dispatch denied"); },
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
    );

    await worker.runOnce();
    expect(client.fail).toHaveBeenCalledWith(
      job.id, "test failure", { exit_code: 2, stderr: "test failure" }
    );
  });

  it("fails closed when hosted authorization is denied", async () => {
    const client = fakeClient({ authorize: vi.fn().mockResolvedValue(false) });
    const dispatcher = vi.fn().mockResolvedValue({});
    const worker = new RemoteAgentBridgeWorker(client, dispatcher);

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
    const worker = new RemoteAgentBridgeWorker(client, dispatcher);

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(client.fail).toHaveBeenCalledWith(
      job.id,
      expect.stringContaining("authorization"),
      { authorization_denied: true }
    );
  });

  it("fails closed when hosted authorization cannot be checked", async () => {
    const client = fakeClient({ authorize: vi.fn().mockRejectedValue(new Error("relay unavailable")) });
    const dispatcher = vi.fn().mockResolvedValue({});
    const worker = new RemoteAgentBridgeWorker(client, dispatcher);

    expect(await worker.runOnce()).toBe(true);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(client.fail).toHaveBeenCalledWith(
      job.id,
      expect.stringContaining("authorization"),
      { authorization_denied: true }
    );
  });

  it("validates polling and heartbeat intervals", () => {
    const client = fakeClient();
    expect(() => new RemoteAgentBridgeWorker(client, undefined, {
      pollIntervalMs: 500
    })).toThrow("Remote poll interval must be between 1 and 60 seconds.");
    expect(() => new RemoteAgentBridgeWorker(client, undefined, {
      heartbeatIntervalMs: 60_000
    })).toThrow("Remote heartbeat interval must be between 1 and 59 seconds.");
  });
});
