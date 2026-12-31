import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentJobStore } from "../packages/agent-bridge/job-store.js";
import { AgentBridgeWorker } from "../packages/agent-bridge/worker.js";
import { getWorkspaceRoot } from "../packages/core/workspaces.js";
import type { DeviceRegistry } from "../packages/agent-bridge/device-registry.js";

describe("AgentBridgeWorker", () => {
  let directory: string;
  let store: AgentJobStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-worker-"));
    store = new AgentJobStore(join(directory, "queue.sqlite"));
  });

  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("claims, dispatches, and persists a successful result", async () => {
    const job = store.enqueueJob({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: {}
    });
    const worker = new AgentBridgeWorker(
      store,
      async () => ({ summary: "healthy", exit_code: 0 })
    );

    expect(await worker.runOnce()).toBe(true);
    const finished = store.getJob(job.id);
    expect(finished?.status).toBe("completed");
    expect(finished?.result).toEqual({ summary: "healthy", exit_code: 0 });
    expect(finished?.leaseUntil).toBeNull();
  });

  it("marks a fixed command with a nonzero exit code as failed", async () => {
    const job = store.enqueueJob({
      kind: "test",
      workspace: "mahfal-tools",
      payload: { suite: "all" }
    });
    const worker = new AgentBridgeWorker(
      store,
      async () => ({ exit_code: 2, stdout: "", stderr: "tests failed" })
    );

    await worker.runOnce();
    const finished = store.getJob(job.id);
    expect(finished?.status).toBe("failed");
    expect(finished?.error).toBe("tests failed");
    expect(finished?.result?.exit_code).toBe(2);
  });

  it("records dispatcher exceptions as failed jobs", async () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "README.md" }
    });
    const worker = new AgentBridgeWorker(
      store,
      async () => { throw new Error("read operation denied"); }
    );

    await worker.runOnce();
    const finished = store.getJob(job.id);
    expect(finished?.status).toBe("failed");
    expect(finished?.error).toBe("read operation denied");
    expect(finished?.result?.dispatch_error).toBe("read operation denied");
  });

  it("returns false when there is no queued work", async () => {
    const worker = new AgentBridgeWorker(store, async () => ({}));
    expect(await worker.runOnce()).toBe(false);
  });


  it("fails device-backed jobs closed when no registry is configured", async () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "README.md" },
      deviceId: "device-1",
      agentId: "agent-1",
      registryWorkspaceId: "workspace-1"
    });
    let dispatched = false;
    const worker = new AgentBridgeWorker(store, async () => {
      dispatched = true;
      return {};
    });

    expect(await worker.runOnce()).toBe(true);
    expect(dispatched).toBe(false);
    expect(store.getJob(job.id)?.status).toBe("failed");
    expect(store.getJob(job.id)?.result?.authorization_denied).toBe(true);
  });

  it("aborts a running device-backed job when its authorization is revoked", async () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "README.md" },
      deviceId: "device-1",
      agentId: "agent-1",
      registryWorkspaceId: "workspace-1"
    });
    let authorized = true;
    const registry = {
      getDevice: () => ({ id: "device-1", status: authorized ? "active" : "revoked" }),
      getWorkspace: () => ({
        id: "workspace-1",
        deviceId: "device-1",
        rootPath: getWorkspaceRoot("mahfal-tools"),
        status: "active"
      }),
      authorizeAgent: () => authorized
    } as unknown as DeviceRegistry;
    let dispatched = false;
    let signal: AbortSignal | undefined;
    const worker = new AgentBridgeWorker(store, async (_job, jobSignal) => {
      dispatched = true;
      signal = jobSignal;
      return new Promise(resolve => {
        jobSignal?.addEventListener("abort", () => resolve({ cancelled: true }), { once: true });
      });
    }, {
      registry,
      leaseMs: 5_000,
      heartbeatIntervalMs: 1_000
    });

    const running = worker.runOnce();
    while (!dispatched) await new Promise(resolve => setTimeout(resolve, 5));
    authorized = false;
    await running;

    expect(signal?.aborted).toBe(true);
    expect(store.getJob(job.id)?.status).toBe("failed");
    expect(store.getJob(job.id)?.result?.authorization_denied).toBe(true);
  });

  it("aborts dispatch and does not finalize a job after lease renewal fails", async () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "README.md" }
    });
    const heartbeat = store.heartbeatJob.bind(store);
    store.heartbeatJob = (() => { throw new Error("lease lost"); }) as typeof store.heartbeatJob;
    let signal: AbortSignal | undefined;
    const worker = new AgentBridgeWorker(store, async (_job, jobSignal) => {
      signal = jobSignal;
      return new Promise(resolve => {
        jobSignal?.addEventListener("abort", () => resolve({ completed: true }), { once: true });
      });
    }, { leaseMs: 5_000, heartbeatIntervalMs: 1_000 });

    await worker.runOnce();

    expect(signal?.aborted).toBe(true);
    expect(store.getJob(job.id)?.status).toBe("running");
    store.heartbeatJob = heartbeat;
  });

  it("validates worker timing configuration", () => {
    expect(() => new AgentBridgeWorker(store, async () => ({}), {
      leaseMs: 5_000,
      heartbeatIntervalMs: 5_000
    })).toThrow("Heartbeat interval must be at least 1 second and shorter than the lease.");
  });
});
