import type { AgentJob } from "./job-store.js";
import { dispatchAgentJob } from "./dispatcher.js";
import {
  RemoteAgentRelayClient,
  type RemoteRelayJob
} from "./remote-client.js";

export interface RemoteAgentBridgeWorkerOptions {
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
}

export type RemoteAgentJobDispatcher = (job: AgentJob) => Promise<unknown>;

const DEFAULTS = {
  pollIntervalMs: 5_000,
  heartbeatIntervalMs: 20_000
};

function resultObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: String(value) };
  }
  return value as Record<string, unknown>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toAgentJob(job: RemoteRelayJob): AgentJob {
  if (
    !job || typeof job.id !== "string" ||
    !["inspect", "edit", "test", "build", "diagnose"].includes(job.kind) ||
    !["mahfal-tools", "mahfal-ai"].includes(job.workspace) ||
    !job.payload || typeof job.payload !== "object" || Array.isArray(job.payload) ||
    job.status !== "running"
  ) {
    throw new Error("Relay returned a malformed or unsupported job.");
  }

  return {
    id: job.id,
    kind: job.kind,
    workspace: job.workspace,
    payload: job.payload,
    status: "running",
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    leaseUntil: job.lease_until,
    error: job.error,
    result: job.result
  };
}

/**
 * Polls the hosted relay over outbound HTTPS and executes only the existing
 * fixed Agent Bridge dispatcher. It does not open a listener or access the
 * remote database directly.
 */
export class RemoteAgentBridgeWorker {
  private stopping = false;
  private loopPromise: Promise<void> | null = null;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;

  constructor(
    private readonly client: RemoteAgentRelayClient,
    private readonly dispatcher: RemoteAgentJobDispatcher = dispatchAgentJob,
    options: RemoteAgentBridgeWorkerOptions = {}
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs;

    if (!Number.isInteger(this.pollIntervalMs) ||
        this.pollIntervalMs < 1_000 || this.pollIntervalMs > 60_000) {
      throw new Error("Remote poll interval must be between 1 and 60 seconds.");
    }
    if (!Number.isInteger(this.heartbeatIntervalMs) ||
        this.heartbeatIntervalMs < 1_000 || this.heartbeatIntervalMs >= 60_000) {
      throw new Error("Remote heartbeat interval must be between 1 and 59 seconds.");
    }
  }

  async runOnce(): Promise<boolean> {
    const remoteJob = await this.client.claim();
    if (!remoteJob) return false;

    const job = toAgentJob(remoteJob);
    let leaseLost = false;
    let heartbeatRunning = false;

    const heartbeat = setInterval(() => {
      if (heartbeatRunning || leaseLost) return;
      heartbeatRunning = true;
      void this.client.heartbeat(job.id)
        .catch(() => { leaseLost = true; })
        .finally(() => { heartbeatRunning = false; });
    }, this.heartbeatIntervalMs);

    try {
      const result = resultObject(await this.dispatcher(job));
      if (leaseLost) return true;

      if (typeof result.exit_code === "number" && result.exit_code !== 0) {
        const detail = String(result.stderr ?? result.stdout ?? "Operation failed.");
        await this.client.fail(job.id, detail || "Operation failed.", result);
      } else {
        await this.client.complete(job.id, result);
      }
    } catch (error) {
      if (!leaseLost) {
        try {
          await this.client.fail(job.id, errorMessage(error), {
            dispatch_error: errorMessage(error)
          });
        } catch {
          // A lost lease or network outage must not be finalized by this worker.
        }
      }
    } finally {
      clearInterval(heartbeat);
    }

    return true;
  }

  start(): Promise<void> {
    if (this.loopPromise) return this.loopPromise;
    this.stopping = false;
    this.loopPromise = this.runLoop().finally(() => {
      this.loopPromise = null;
    });
    return this.loopPromise;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.loopPromise;
  }

  private async runLoop(): Promise<void> {
    while (!this.stopping) {
      let processed = false;
      try {
        processed = await this.runOnce();
      } catch {
        // A temporary network error must not permanently stop remote polling.
      }
      if (!processed && !this.stopping) {
        await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
      }
    }
  }
}
