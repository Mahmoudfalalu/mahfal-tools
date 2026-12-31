import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../packages/core/workspaces.js", () => ({
  getWorkspaceRoot: () => "/virtual/mahfal-tools"
}));
import type { RemoteAgentRelayClient, RemoteRelayJob } from "../packages/agent-bridge/remote-client.js";
import { RemoteAgentBridgeWorker } from "../packages/agent-bridge/remote-worker.js";
import {
  readRemoteWorkerStatus,
  sanitizeRemoteWorkerError,
  writeRemoteWorkerStatus,
  type RemoteWorkerStatus
} from "../packages/agent-bridge/remote-status.js";

const directories: string[] = [];

function temporaryPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "mahfal-remote-status-"));
  directories.push(directory);
  return join(directory, "remote-status.json");
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function sampleStatus(): RemoteWorkerStatus {
  const now = new Date().toISOString();
  return {
    state: "connected",
    pid: process.pid,
    startedAt: now,
    updatedAt: now,
    pollIntervalMs: 5_000,
    heartbeatIntervalMs: 20_000,
    lastPollAttemptAt: now,
    lastSuccessfulPollAt: now,
    lastHeartbeatAt: null,
    lastError: null,
    consecutiveFailures: 0,
    totalFailures: 0,
    heartbeatFailures: 0,
    lastHeartbeatError: null,
    jobsProcessed: 0,
    currentJobId: null,
    lastJobFinishedAt: null,
    lastJobOutcome: null,
    lastJobError: null
  };
}

function sampleJob(): RemoteRelayJob {
  const now = new Date().toISOString();
  return {
    id: "job-123",
    kind: "diagnose",
    workspace: "mahfal-tools",
    payload: {},
    status: "running",
    created_at: now,
    updated_at: now,
    lease_until: null,
    error: null,
    result: null,
    device_id: "device-1",
    agent_id: "agent-1",
    registry_workspace_id: "workspace-1",
    attempts: 1
  };
}

function mockClient(job: RemoteRelayJob) {
  return {
    claim: vi.fn().mockResolvedValue(job),
    authorize: vi.fn().mockResolvedValue(true),
    heartbeat: vi.fn().mockResolvedValue(undefined),
    complete: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined)
  } as unknown as RemoteAgentRelayClient;
}

describe("remote worker diagnostics", () => {
  it("writes atomically readable diagnostics with owner-only permissions", () => {
    const path = temporaryPath();
    const status = sampleStatus();

    writeRemoteWorkerStatus(status, path);

    expect(readRemoteWorkerStatus(path)).toEqual(status);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("rejects malformed diagnostics rather than trusting their contents", () => {
    const path = temporaryPath();
    writeFileSync(path, JSON.stringify({ state: "connected", pid: "not-a-pid" }));

    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );
  });

  it("redacts bearer credentials, secret assignments, and URL query strings", () => {
    const message = sanitizeRemoteWorkerError(
      new Error("Bearer abc123 api_key=topsecret https://relay.example/path?token=private")
    );

    expect(message).not.toContain("abc123");
    expect(message).not.toContain("topsecret");
    expect(message).not.toContain("private");
    expect(message).toContain("Bearer [redacted]");
    expect(message).toContain("api_key=[redacted]");
    expect(message).toContain("https://relay.example/path?[redacted]");
  });

  it("records a successful poll and completed job", async () => {
    const path = temporaryPath();
    const client = mockClient(sampleJob());
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => ({ exit_code: 0, summary: "ok" }),
      { statusPath: path }
    );

    await expect(worker.runOnce()).resolves.toBe(true);

    const status = readRemoteWorkerStatus(path);
    expect(status?.state).toBe("connected");
    expect(status?.lastSuccessfulPollAt).toBeTruthy();
    expect(status?.jobsProcessed).toBe(1);
    expect(status?.currentJobId).toBeNull();
    expect(status?.lastJobOutcome).toBe("completed");
    expect(status?.lastJobFinishedAt).toBeTruthy();
    expect(status?.lastJobError).toBeNull();
  });

  it("records dispatcher failures even when the relay accepts the failure update", async () => {
    const path = temporaryPath();
    const client = mockClient(sampleJob());
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => { throw new Error("test runner crashed"); },
      { statusPath: path }
    );

    await expect(worker.runOnce()).resolves.toBe(true);

    const status = readRemoteWorkerStatus(path);
    expect(client.fail).toHaveBeenCalledWith(
      "job-123",
      "test runner crashed",
      { dispatch_error: "test runner crashed" }
    );
    expect(status?.state).toBe("connected");
    expect(status?.lastJobOutcome).toBe("failed");
    expect(status?.lastJobError).toBe("test runner crashed");
    expect(status?.jobsProcessed).toBe(1);
  });

  it("records nonzero dispatcher exit results as failed jobs", async () => {
    const path = temporaryPath();
    const client = mockClient(sampleJob());
    const worker = new RemoteAgentBridgeWorker(
      client,
      async () => ({ exit_code: 2, stderr: "unit tests failed" }),
      { statusPath: path }
    );

    await expect(worker.runOnce()).resolves.toBe(true);

    const status = readRemoteWorkerStatus(path);
    expect(client.fail).toHaveBeenCalledWith(
      "job-123",
      "unit tests failed",
      { exit_code: 2, stderr: "unit tests failed" }
    );
    expect(status?.lastJobOutcome).toBe("failed");
    expect(status?.lastJobError).toBe("unit tests failed");
  });

  it("records consecutive polling failures without terminating the worker", async () => {
    const path = temporaryPath();
    const client = {
      claim: vi.fn().mockRejectedValue(new Error("relay unavailable")),
      heartbeat: vi.fn(),
      complete: vi.fn(),
      fail: vi.fn()
    } as unknown as RemoteAgentRelayClient;
    const worker = new RemoteAgentBridgeWorker(client, undefined, { statusPath: path });

    await expect(worker.runOnce()).rejects.toThrow("relay unavailable");

    const status = readRemoteWorkerStatus(path);
    expect(status?.state).toBe("degraded");
    expect(status?.consecutiveFailures).toBe(1);
    expect(status?.totalFailures).toBe(1);
    expect(status?.lastError).toBe("relay unavailable");
  });

  it("marks malformed claimed jobs as degraded instead of silently treating the relay as healthy", async () => {
    const path = temporaryPath();
    const malformedJob = { id: "bad-job", kind: "shell", workspace: "mahfal-tools" };
    const client = {
      claim: vi.fn().mockResolvedValue(malformedJob),
      heartbeat: vi.fn(),
      complete: vi.fn(),
      fail: vi.fn()
    } as unknown as RemoteAgentRelayClient;
    const worker = new RemoteAgentBridgeWorker(client, undefined, { statusPath: path });

    await expect(worker.runOnce()).rejects.toThrow(
      "Relay returned a malformed or unsupported job."
    );

    const status = readRemoteWorkerStatus(path);
    expect(status?.state).toBe("degraded");
    expect(status?.totalFailures).toBe(1);
    expect(status?.lastError).toBe("Relay returned a malformed or unsupported job.");
    expect(client.complete).not.toHaveBeenCalled();
  });
 
  it("rejects diagnostics with missing required fields", () => {
    const path = temporaryPath();
    const status = sampleStatus() as unknown as Record<string, unknown>;
    delete status.lastHeartbeatError;
    writeFileSync(path, JSON.stringify(status));

    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );
  });

  it("rejects invalid timestamps, intervals, and negative counters", () => {
    const path = temporaryPath();
    const status = sampleStatus() as unknown as Record<string, unknown>;
    status.updatedAt = "not-a-date";
    writeFileSync(path, JSON.stringify(status));

    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );

    status.updatedAt = new Date().toISOString();
    status.pollIntervalMs = 0;
    writeFileSync(path, JSON.stringify(status));
    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );

    status.pollIntervalMs = 5_000;
    status.totalFailures = -1;
    writeFileSync(path, JSON.stringify(status));
    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );
  });

  it("rejects parseable but non-canonical and impossible ISO timestamps", () => {
    const path = temporaryPath();
    const status = sampleStatus() as unknown as Record<string, unknown>;

    for (const timestamp of [
      "12/31/2026",
      "2026-02-30T12:00:00.000Z",
      "2026-12-31 12:00:00",
      "2026-12-31T12:00:00Z"
    ]) {
      status.updatedAt = timestamp;
      writeFileSync(path, JSON.stringify(status));
      expect(() => readRemoteWorkerStatus(path)).toThrow(
        "Remote worker diagnostics file is invalid."
      );
    }
  });

  it("rejects non-string nullable diagnostic fields", () => {
    const path = temporaryPath();
    const status = sampleStatus() as unknown as Record<string, unknown>;
    status.lastError = { message: "unexpected object" };
    writeFileSync(path, JSON.stringify(status));

    expect(() => readRemoteWorkerStatus(path)).toThrow(
      "Remote worker diagnostics file is invalid."
    );
  });
});
