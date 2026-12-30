import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export type RemoteWorkerConnectionState =
  | "starting"
  | "connected"
  | "degraded"
  | "stopped";

export type RemoteWorkerJobOutcome = "completed" | "failed" | "lease_lost";

export interface RemoteWorkerStatus {
  state: RemoteWorkerConnectionState;
  pid: number;
  startedAt: string;
  updatedAt: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  lastPollAttemptAt: string | null;
  lastSuccessfulPollAt: string | null;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  totalFailures: number;
  heartbeatFailures: number;
  lastHeartbeatError: string | null;
  jobsProcessed: number;
  currentJobId: string | null;
  lastJobFinishedAt: string | null;
  lastJobOutcome: RemoteWorkerJobOutcome | null;
  lastJobError: string | null;
}

export function getRemoteWorkerStatusPath(): string {
  return resolve(
    process.env.MAHFAL_AGENT_REMOTE_STATUS ??
    `${homedir()}/.mahfal-tools/agent-bridge-remote.status.json`
  );
}

/** Keep diagnostics useful without persisting credentials or URL query strings. */
export function sanitizeRemoteWorkerError(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  message = message
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/(api[_-]?key|token|secret|authorization)\s*[:=]\s*["']?[^\s,"']+/gi, "$1=[redacted]")
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]*/gi, "$1?[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  return message.slice(0, 300) || "Unknown remote worker error.";
}

export function writeRemoteWorkerStatus(
  status: RemoteWorkerStatus,
  path = getRemoteWorkerStatusPath()
): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(status, null, 2), "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(temporaryPath, path);
    chmodSync(path, 0o600);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    } catch { /* Preserve the original diagnostics error. */ }
    throw error;
  }
}

export function readRemoteWorkerStatus(
  path = getRemoteWorkerStatusPath()
): RemoteWorkerStatus | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Remote worker diagnostics file is unreadable.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Remote worker diagnostics file is invalid.");
  }
  const value = parsed as Record<string, unknown>;
  if (
    !["starting", "connected", "degraded", "stopped"].includes(String(value.state)) ||
    !Number.isSafeInteger(value.pid) ||
    typeof value.updatedAt !== "string" ||
    typeof value.startedAt !== "string" ||
    !Number.isSafeInteger(value.consecutiveFailures) ||
    !Number.isSafeInteger(value.totalFailures) ||
    !Number.isSafeInteger(value.heartbeatFailures) ||
    !Number.isSafeInteger(value.jobsProcessed) ||
    !(value.lastJobOutcome === null || ["completed", "failed", "lease_lost"].includes(String(value.lastJobOutcome))) ||
    !(value.lastJobFinishedAt === null || typeof value.lastJobFinishedAt === "string") ||
    !(value.lastJobError === null || typeof value.lastJobError === "string")
  ) {
    throw new Error("Remote worker diagnostics file is invalid.");
  }
  return value as unknown as RemoteWorkerStatus;
}
