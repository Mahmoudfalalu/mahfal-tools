import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentJobStore } from "../packages/agent-bridge/job-store.js";

describe("AgentJobStore", () => {
  let directory: string;
  let databasePath: string;
  let store: AgentJobStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-bridge-"));
    databasePath = join(directory, "queue.sqlite");
    store = new AgentJobStore(databasePath);
  });

  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("persists a queued job with a generated identifier", () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { target: "package.json" }
    });

    expect(job.id).toBeTruthy();
    expect(job.status).toBe("queued");
    expect(job.payload).toEqual({ target: "package.json" });
    expect(store.getJob(job.id)?.workspace).toBe("mahfal-tools");
  });

  it("claims queued jobs once and completes running jobs", () => {
    const first = store.enqueueJob({
      kind: "test",
      workspace: "mahfal-tools",
      payload: { command: "npm test" }
    });
    store.enqueueJob({
      kind: "build",
      workspace: "mahfal-tools",
      payload: {}
    });

    expect(store.claimNextJob()?.id).toBe(first.id);
    expect(store.getJob(first.id)?.status).toBe("running");
    expect(store.completeJob(first.id).status).toBe("completed");
    expect(store.claimNextJob()?.kind).toBe("build");
  });

  it("assigns and renews a worker lease", () => {
    const job = store.enqueueJob({
      kind: "test",
      workspace: "mahfal-tools",
      payload: {}
    });
    const claimed = store.claimNextJob(30_000)!;
    expect(claimed.id).toBe(job.id);
    expect(claimed.leaseUntil).toBeTruthy();

    const renewed = store.heartbeatJob(job.id, 60_000);
    expect(renewed.leaseUntil).toBeTruthy();
    expect(new Date(renewed.leaseUntil!).getTime())
      .toBeGreaterThan(new Date(claimed.leaseUntil!).getTime());
  });

  it("requeues jobs whose worker lease has expired", () => {
    const job = store.enqueueJob({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: {}
    });
    store.claimNextJob(5_000);

    const recovered = store.recoverExpiredJobs(
      new Date(Date.now() + 6_000)
    );
    expect(recovered).toContain(job.id);
    expect(store.getJob(job.id)?.status).toBe("queued");
    expect(store.getJob(job.id)?.leaseUntil).toBeNull();
    expect(store.listAudit(job.id).map(entry => entry.event))
      .toContain("job_recovered_after_lease_expiry");
  });

  it("returns null when the queue is empty", () => {
    expect(store.claimNextJob()).toBeNull();
  });

  it("rejects unsupported job kinds and workspaces", () => {
    expect(() => store.enqueueJob({
      kind: "shell" as never,
      workspace: "mahfal-tools",
      payload: {}
    })).toThrow("Unsupported job kind.");

    expect(() => store.enqueueJob({
      kind: "inspect",
      workspace: "/tmp" as never,
      payload: {}
    })).toThrow("Unsupported workspace.");
  });

  it("rejects non-object and oversized payloads", () => {
    expect(() => store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: [] as never
    })).toThrow("A JSON object is required.");

    expect(() => store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { data: "x".repeat(65 * 1024) }
    })).toThrow("Payload exceeds the permitted size.");
  });

  it("pauses a job for approval and requeues it only after approval", () => {
    const job = store.enqueueJob({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: { proposedAction: "push" }
    });
    store.claimNextJob();

    const approval = store.requestApproval(job.id, "git_push", {
      branch: "feature/termux-agent-bridge"
    });
    expect(approval.status).toBe("pending");
    expect(store.getJob(job.id)?.status).toBe("awaiting_approval");
    expect(store.claimNextJob()).toBeNull();

    expect(store.decideApproval(approval.id, "approved").status).toBe("approved");
    expect(store.getJob(job.id)?.status).toBe("queued");
    expect(store.claimNextJob()?.id).toBe(job.id);
  });

  it("cancels a job when approval is rejected", () => {
    const job = store.enqueueJob({
      kind: "edit",
      workspace: "mahfal-tools",
      payload: { file: "src/index.ts" }
    });
    const approval = store.requestApproval(job.id, "delete", {
      path: "src/old.ts"
    });

    store.decideApproval(approval.id, "rejected");
    expect(store.getJob(job.id)?.status).toBe("cancelled");
    expect(store.claimNextJob()).toBeNull();
  });

  it("allows only one pending approval per job", () => {
    const job = store.enqueueJob({
      kind: "edit",
      workspace: "mahfal-tools",
      payload: {}
    });
    store.requestApproval(job.id, "deploy", { target: "production" });

    expect(() =>
      store.requestApproval(job.id, "git_push", { branch: "main" })
    ).toThrow("This job already has a pending approval.");
  });

  it("rejects completion for a job that is not running", () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: {}
    });
    expect(() => store.completeJob(job.id)).toThrow(
      "Only a running job can be completed or failed."
    );
  });

  it("records audit events for queue and approval changes", () => {
    const job = store.enqueueJob({
      kind: "build",
      workspace: "mahfal-tools",
      payload: {}
    });
    const approval = store.requestApproval(job.id, "deploy", {
      environment: "production"
    });
    store.decideApproval(approval.id, "rejected");

    expect(store.listAudit(job.id).map(entry => entry.event)).toEqual([
      "job_queued",
      "approval_requested",
      "approval_decided"
    ]);
  });


  it("persists device ownership metadata without storing a device token", () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: { file_path: "README.md" },
      deviceId: "device-1",
      agentId: "agent-1",
      registryWorkspaceId: "workspace-1"
    });
    expect(job.deviceId).toBe("device-1");
    expect(job.agentId).toBe("agent-1");
    expect(job.registryWorkspaceId).toBe("workspace-1");
    expect(JSON.stringify(job)).not.toContain("deviceToken");
  });

  it("rejects incomplete device ownership metadata", () => {
    expect(() => store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-tools",
      payload: {},
      deviceId: "device-1"
    })).toThrow("Device-backed jobs require complete valid ownership metadata.");
  });

  it("persists jobs after reopening the database", () => {
    const job = store.enqueueJob({
      kind: "inspect",
      workspace: "mahfal-ai",
      payload: { target: "knowledge" }
    });
    store.close();
    store = new AgentJobStore(databasePath);

    expect(store.getJob(job.id)?.payload).toEqual({ target: "knowledge" });
  });
});
