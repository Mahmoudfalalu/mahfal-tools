import { describe, expect, it } from "vitest";
import { validateEditPayload, dispatchAgentJob } from "../packages/agent-bridge/dispatcher.js";
import type { AgentJob } from "../packages/agent-bridge/job-store.js";

describe("Agent Bridge dispatcher validation", () => {
  it("accepts a bounded create payload", () => {
    expect(validateEditPayload({
      file_path: "src/new.ts",
      content: "export const value = 1;",
      mode: "create"
    }).mode).toBe("create");
  });

  it("rejects extra edit payload properties", () => {
    expect(() => validateEditPayload({
      file_path: "src/new.ts",
      content: "x",
      mode: "create",
      command: "rm -rf"
    })).toThrow("Edit payload requires only file_path, content, and mode.");
  });

  it("rejects oversized or binary edit content", () => {
    expect(() => validateEditPayload({
      file_path: "src/new.ts",
      content: "x".repeat(128 * 1024 + 1),
      mode: "create"
    })).toThrow("Edit path or content is invalid or exceeds 128 KB.");

    expect(() => validateEditPayload({
      file_path: "src/new.ts",
      content: "bad\0content",
      mode: "create"
    })).toThrow("Edit path or content is invalid or exceeds 128 KB.");
  });

  it("requires a claimed running job", async () => {
    const job = {
      id: "test",
      kind: "build",
      workspace: "mahfal-tools",
      payload: {},
      status: "queued",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      leaseUntil: null,
      error: null,
      result: null,
      deviceId: null,
      agentId: null,
      registryWorkspaceId: null
    } as AgentJob;
    await expect(dispatchAgentJob(job)).rejects.toThrow(
      "Only a claimed running job can be dispatched."
    );
  });

  it("rejects unsupported test suite names before running anything", async () => {
    const job = {
      id: "test",
      kind: "test",
      workspace: "mahfal-tools",
      payload: { suite: "arbitrary-command" },
      status: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      leaseUntil: null,
      error: null,
      result: null,
      deviceId: null,
      agentId: null,
      registryWorkspaceId: null
    } as AgentJob;
    await expect(dispatchAgentJob(job)).rejects.toThrow(
      "Test suite must be all or agent-bridge."
    );
  });
});
