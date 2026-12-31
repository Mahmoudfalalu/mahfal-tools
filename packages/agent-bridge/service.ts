import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { AgentJobStore } from "./job-store.js";
import { AgentBridgeWorker } from "./worker.js";
import { DeviceRegistry } from "./device-registry.js";

interface WorkerLock {
  pid: number;
  token: string;
  startedAt: string;
}

export function getWorkerLockPath(): string {
  return resolve(process.env.MAHFAL_AGENT_PID ??
    `${homedir()}/.mahfal-tools/agent-bridge.worker.pid`);
}

function readLock(path: string): WorkerLock | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Worker lock file is unreadable; inspect it before removing it.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Worker lock file is invalid; inspect it before removing it.");
  }
  const lock = parsed as Record<string, unknown>;
  if (!Number.isSafeInteger(lock.pid) || Number(lock.pid) <= 0 ||
      typeof lock.token !== "string" || typeof lock.startedAt !== "string") {
    throw new Error("Worker lock file is invalid; inspect it before removing it.");
  }
  return lock as unknown as WorkerLock;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isAgentBridgeProcess(pid: number): boolean {
  if (!processIsAlive(pid)) return false;
  try {
    const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
    return command.includes("packages/agent-bridge/cli.ts") ||
      command.includes("agent-bridge/cli.js");
  } catch {
    // On platforms without /proc, do not signal a PID we cannot identify.
    return false;
  }
}

export function getAgentBridgeStatus(): {
  running: boolean;
  pid: number | null;
  lockPath: string;
  stale: boolean;
} {
  const lockPath = getWorkerLockPath();
  const lock = readLock(lockPath);
  if (!lock) return { running: false, pid: null, lockPath, stale: false };
  const running = isAgentBridgeProcess(lock.pid);
  return {
    running,
    pid: running ? lock.pid : null,
    lockPath,
    stale: !running
  };
}

export function requestAgentBridgeStop(): boolean {
  const lockPath = getWorkerLockPath();
  const lock = readLock(lockPath);
  if (!lock) return false;
  if (!isAgentBridgeProcess(lock.pid)) {
    // Keep stale locks for explicit inspection; never mutate them from stop.
    return false;
  }
  if (lock.pid === process.pid) {
    throw new Error("The worker cannot request its own stop through the CLI.");
  }
  process.kill(lock.pid, "SIGTERM");
  return true;
}

function acquireLock(path: string): WorkerLock {
  const lock: WorkerLock = {
    pid: process.pid,
    token: randomUUID(),
    startedAt: new Date().toISOString()
  };
  const writeLock = () => {
    const fd = openSync(path, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(lock), "utf8");
    } finally {
      closeSync(fd);
    }
  };

  try {
    writeLock();
    return lock;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }

  const existing = readLock(path);
  if (existing && isAgentBridgeProcess(existing.pid)) {
    throw new Error(`Agent Bridge worker is already running (PID ${existing.pid}).`);
  }
  if (!existing) throw new Error("Worker lock changed while starting; retry.");
  unlinkSync(path);
  try {
    writeLock();
    return lock;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Another worker is starting; retry in a moment.");
    }
    throw error;
  }
}

/**
 * Runs one foreground worker process. Suitable for Termux:runit; it does not
 * daemonize, open a network listener, or install itself at device startup.
 */
export async function runAgentBridgeService(): Promise<void> {
  const lockPath = getWorkerLockPath();
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const lock = acquireLock(lockPath);
  let store: AgentJobStore;
  try {
    store = new AgentJobStore();
  } catch (error) {
    try {
      const current = readLock(lockPath);
      if (current?.token === lock.token) unlinkSync(lockPath);
    } catch { /* Preserve an unexpected lock file for manual inspection. */ }
    throw error;
  }
  const registry = new DeviceRegistry();
  const worker = new AgentBridgeWorker(store, undefined, { registry });
  let stopping = false;

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void worker.stop().finally(() => {
      registry.close();
      store.close();
      try {
        const current = readLock(lockPath);
        if (current?.token === lock.token) unlinkSync(lockPath);
      } catch {
        // Preserve an unexpected lock file for manual inspection.
      }
    });
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    await worker.start();
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    if (!stopping) {
      registry.close();
      store.close();
      const current = readLock(lockPath);
      if (current?.token === lock.token) unlinkSync(lockPath);
    }
  }
}
