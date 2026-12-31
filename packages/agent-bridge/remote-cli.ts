import { readFileSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import { RemoteAgentRelayClient } from "./remote-client.js";
import { RemoteAgentBridgeWorker } from "./remote-worker.js";
import {
  getRemoteWorkerStatusPath,
  readRemoteWorkerStatus,
  type RemoteWorkerStatus
} from "./remote-status.js";

function isRemoteWorkerProcess(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    const executable = args[0]?.split("/").pop();
    const scriptIndex = args.findIndex(argument =>
      argument === "packages/agent-bridge/remote-cli.ts" ||
      argument === "packages/agent-bridge/remote-cli.js"
    );
    if (
      !["node", "nodejs"].includes(executable ?? "") ||
      scriptIndex < 1 ||
      args.includes("-e") ||
      args.includes("--eval") ||
      args[scriptIndex - 2] !== "--import" ||
      args[scriptIndex - 1] !== "tsx"
    ) {
      return false;
    }
    return resolve(readlinkSync(`/proc/${pid}/cwd`)) === resolve(process.cwd());
  } catch {
    return false;
  }
}

function formatTime(value: string | null): string {
  return value ?? "never";
}

function printStatus(status: RemoteWorkerStatus | null): void {
  if (!status) {
    process.stdout.write(
      `Remote Agent Bridge has no diagnostics record (${getRemoteWorkerStatusPath()}).\n`
    );
    process.exitCode = 1;
    return;
  }

  const running = isRemoteWorkerProcess(status.pid);
  if (!running) {
    process.stdout.write(
      `Remote Agent Bridge is not running; diagnostics may be stale (last state: ${status.state}, PID ${status.pid}).\n`
    );
    process.stdout.write(`Last successful poll: ${formatTime(status.lastSuccessfulPollAt)}\n`);
    process.exitCode = 1;
    return;
  }

  const lastActivity = Date.parse(status.updatedAt);
  const staleAfterMs = Math.max(
    status.pollIntervalMs * 3,
    status.heartbeatIntervalMs * 2
  );
  const stale = !Number.isFinite(lastActivity) ||
    Date.now() - lastActivity > staleAfterMs;
  const connection = stale ? "stale" : status.state;

  process.stdout.write(`Remote Agent Bridge: ${connection} (PID ${status.pid})\n`);
  process.stdout.write(`Last poll attempt: ${formatTime(status.lastPollAttemptAt)}\n`);
  process.stdout.write(`Last successful poll: ${formatTime(status.lastSuccessfulPollAt)}\n`);
  process.stdout.write(`Last heartbeat: ${formatTime(status.lastHeartbeatAt)}\n`);
  process.stdout.write(`Consecutive failures: ${status.consecutiveFailures}\n`);
  process.stdout.write(`Total failures: ${status.totalFailures}\n`);
  process.stdout.write(`Heartbeat failures: ${status.heartbeatFailures}\n`);
  process.stdout.write(`Jobs processed: ${status.jobsProcessed}\n`);
  process.stdout.write(`Last job outcome: ${status.lastJobOutcome ?? "none"}\n`);
  process.stdout.write(`Last job finished: ${formatTime(status.lastJobFinishedAt)}\n`);
  if (status.currentJobId) {
    process.stdout.write(`Current job: ${status.currentJobId}\n`);
  }
  if (status.lastError) {
    process.stdout.write(`Last worker error: ${status.lastError}\n`);
  }
  if (status.lastHeartbeatError) {
    process.stdout.write(`Last heartbeat error: ${status.lastHeartbeatError}\n`);
  }
  if (status.lastJobError) {
    process.stdout.write(`Last job error: ${status.lastJobError}\n`);
  }
  if (connection === "degraded" || connection === "stale" ||
      status.lastJobOutcome === "failed" || status.lastJobOutcome === "lease_lost") {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "status") {
    try {
      printStatus(readRemoteWorkerStatus());
    } catch (error) {
      process.stderr.write(
        `Remote Agent Bridge status: ${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 1;
    }
    return;
  }

  if (command && command !== "run" && command !== "start") {
    process.stderr.write("Usage: npm run agent:bridge:remote -- <run|start|status>\n");
    process.exitCode = 2;
    return;
  }

  const client = new RemoteAgentRelayClient();
  const worker = new RemoteAgentBridgeWorker(client);

  const shutdown = () => {
    void worker.stop();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  try {
    await worker.start();
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

main().catch(error => {
  process.stderr.write(
    `Remote Agent Bridge: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
});
