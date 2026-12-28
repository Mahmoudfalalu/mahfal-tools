import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getAgentBridgeStatus,
  getWorkerLockPath,
  requestAgentBridgeStop
} from "../packages/agent-bridge/service.js";

describe("Agent Bridge service controls", () => {
  const originalPath = process.env.MAHFAL_AGENT_PID;
  let directory: string;

  afterEach(() => {
    if (originalPath === undefined) delete process.env.MAHFAL_AGENT_PID;
    else process.env.MAHFAL_AGENT_PID = originalPath;
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("reports a stopped worker when no lock exists", () => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-service-"));
    process.env.MAHFAL_AGENT_PID = join(directory, "worker.pid");
    expect(getAgentBridgeStatus()).toMatchObject({
      running: false, pid: null, stale: false
    });
  });

  it("reports a stale lock without deleting it", () => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-service-"));
    process.env.MAHFAL_AGENT_PID = join(directory, "worker.pid");
    const path = getWorkerLockPath();
    const stalePid = 2_000_000_000;
    writeFileSync(path, JSON.stringify({
      pid: stalePid, token: "test-token", startedAt: new Date().toISOString()
    }));
    expect(getAgentBridgeStatus()).toMatchObject({
      running: false, pid: null, stale: true
    });
    expect(requestAgentBridgeStop()).toBe(false);
    expect(readFileSync(path, "utf8")).toContain("test-token");
  });

  it("does not signal an unrelated process whose PID was reused", () => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-service-"));
    process.env.MAHFAL_AGENT_PID = join(directory, "worker.pid");
    const path = getWorkerLockPath();
    writeFileSync(path, JSON.stringify({
      pid: process.pid, token: "reused-pid", startedAt: new Date().toISOString()
    }));
    expect(getAgentBridgeStatus()).toMatchObject({
      running: false, pid: null, stale: true
    });
    expect(requestAgentBridgeStop()).toBe(false);
  });

  it("refuses to interpret a malformed lock as a stopped worker", () => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-agent-service-"));
    process.env.MAHFAL_AGENT_PID = join(directory, "worker.pid");
    const path = getWorkerLockPath();
    writeFileSync(path, "not-json");
    expect(() => getAgentBridgeStatus()).toThrow("Worker lock file is unreadable");
  });
});
