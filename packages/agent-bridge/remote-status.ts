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

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" ||
      !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isCounter(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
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
  const valid =
    ["starting", "connected", "degraded", "stopped"].includes(String(value.state)) &&
    Number.isSafeInteger(value.pid) && (value.pid as number) > 0 &&
    isTimestamp(value.startedAt) &&
    isTimestamp(value.updatedAt) &&
    Number.isSafeInteger(value.pollIntervalMs) &&
    (value.pollIntervalMs as number) >= 1_000 &&
    (value.pollIntervalMs as number) <= 60_000 &&
    Number.isSafeInteger(value.heartbeatIntervalMs) &&
    (value.heartbeatIntervalMs as number) >= 1_000 &&
    (value.heartbeatIntervalMs as number) < 60_000 &&
    (value.lastPollAttemptAt === null || isTimestamp(value.lastPollAttemptAt)) &&
    (value.lastSuccessfulPollAt === null || isTimestamp(value.lastSuccessfulPollAt)) &&
    (value.lastHeartbeatAt === null || isTimestamp(value.lastHeartbeatAt)) &&
    isNullableString(value.lastError) &&
    isCounter(value.consecutiveFailures) &&
    isCounter(value.totalFailures) &&
    isCounter(value.heartbeatFailures) &&
    isNullableString(value.lastHeartbeatError) &&
    isCounter(value.jobsProcessed) &&
    isNullableString(value.currentJobId) &&
    (value.lastJobFinishedAt === null || isTimestamp(value.lastJobFinishedAt)) &&
    (value.lastJobOutcome === null ||
      ["completed", "failed", "lease_lost"].includes(String(value.lastJobOutcome))) &&
    isNullableString(value.lastJobError);

  if (!valid) {
    throw new Error("Remote worker diagnostics file is invalid.");
  }
  return value as unknown as RemoteWorkerStatus;
}
