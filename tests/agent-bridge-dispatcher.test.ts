import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { validateEditPayload, dispatchAgentJob, terminateProcessTree } from "../packages/agent-bridge/dispatcher.js";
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


describe("Agent Bridge process-tree cancellation", () => {
  it.skipIf(process.platform === "win32")("terminates descendants with the command process group", async () => {
    const script = [
      'const { spawn } = require("node:child_process");',
      'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      'process.stdout.write(String(child.pid) + "\\n");',
      'setInterval(() => {}, 1000);'
    ].join("");
    const parent = spawn(process.execPath, ["-e", script], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    let output = "";
    const childPid = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Child process did not start.")), 5_000);
      if (!parent.stdout) {
        clearTimeout(timer);
        reject(new Error("Parent process output stream is unavailable."));
        return;
      }
      parent.stdout.setEncoding("utf8");
      parent.stdout.on("data", (chunk: string) => {
        output += chunk;
        const parsed = Number(output.trim());
        if (Number.isInteger(parsed) && parsed > 0) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });
      parent.once("error", error => {
        clearTimeout(timer);
        reject(error);
      });
    });

    const exited = once(parent, "exit");
    terminateProcessTree(parent);
    await Promise.race([
      exited,
      delay(5_000).then(() => { throw new Error("Parent process did not terminate."); })
    ]);

    let descendantAlive = true;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const stat = readFileSync(`/proc/${childPid}/stat`, "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
        descendantAlive = state !== "Z";
        if (!descendantAlive) break;
        await delay(50);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          descendantAlive = false;
          break;
        }
        throw error;
      }
    }
    expect(descendantAlive).toBe(false);
  });
});
