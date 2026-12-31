import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];

function makeStatusPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "mahfal-remote-cli-"));
  directories.push(directory);
  return join(directory, "status.json");
}

function statusRecord(pid: number) {
  const now = new Date().toISOString();
  return {
    state: "connected",
    pid,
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

function runStatus(path: string) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "packages/agent-bridge/remote-cli.ts", "status"],
    {
      cwd: process.cwd(),
      env: { ...process.env, MAHFAL_AGENT_REMOTE_STATUS: path },
      encoding: "utf8"
    }
  );
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("remote worker CLI status", () => {
  it("does not mistake an unrelated Node -e process for the remote worker", () => {
    const path = makeStatusPath();
    const unrelated = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)", "packages/agent-bridge/remote-cli.ts"],
      { cwd: process.cwd(), stdio: "ignore" }
    );

    try {
      if (!unrelated.pid) throw new Error("Unable to start synthetic process.");
      writeFileSync(path, JSON.stringify(statusRecord(unrelated.pid)));

      const result = runStatus(path);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Remote Agent Bridge is not running");
    } finally {
      unrelated.kill("SIGTERM");
    }
  });

  it("reports a missing diagnostics record without starting a worker", () => {
    const result = runStatus(makeStatusPath());
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("has no diagnostics record");
  });

  it("rejects an unknown CLI command without starting a worker", () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "packages/agent-bridge/remote-cli.ts", "restart"],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("<run|start|status>");
  });
});
