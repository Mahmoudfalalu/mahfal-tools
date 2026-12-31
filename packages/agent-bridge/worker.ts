import type { AgentJob, AgentJobStore } from "./job-store.js";
import { dispatchAgentJob } from "./dispatcher.js";
import { DeviceRegistry } from "./device-registry.js";
import { revalidateQueuedDeviceJob } from "./device-authorization.js";

export interface AgentBridgeWorkerOptions {
  pollIntervalMs?: number;
  leaseMs?: number;
  heartbeatIntervalMs?: number;
  registry?: DeviceRegistry;
}

export type AgentJobDispatcher = (job: AgentJob, signal?: AbortSignal) => Promise<unknown>;

const DEFAULTS = {
  pollIntervalMs: 1_000,
  leaseMs: 60_000,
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

/**
 * Single-process polling worker. It only executes operations exposed by the
 * fixed dispatcher and relies on the store lease to recover interrupted jobs.
 */
export class AgentBridgeWorker {
  private stopping = false;
  private loopPromise: Promise<void> | null = null;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly registry?: DeviceRegistry;

  constructor(
    private readonly store: AgentJobStore,
    private readonly dispatcher: AgentJobDispatcher = dispatchAgentJob,
    options: AgentBridgeWorkerOptions = {}
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
    this.leaseMs = options.leaseMs ?? DEFAULTS.leaseMs;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs;
    this.registry = options.registry;

    if (!Number.isInteger(this.pollIntervalMs) ||
        this.pollIntervalMs < 100 || this.pollIntervalMs > 60_000) {
      throw new Error("Poll interval must be between 100 ms and 60 seconds.");
    }
    if (!Number.isInteger(this.leaseMs) ||
        this.leaseMs < 5_000 || this.leaseMs > 3_600_000) {
      throw new Error("Lease duration must be between 5 seconds and 1 hour.");
    }
    if (!Number.isInteger(this.heartbeatIntervalMs) ||
        this.heartbeatIntervalMs < 1_000 ||
        this.heartbeatIntervalMs >= this.leaseMs) {
      throw new Error("Heartbeat interval must be at least 1 second and shorter than the lease.");
    }
  }

  /** Claims and processes at most one queued job. Useful for tests and diagnostics. */
  async runOnce(): Promise<boolean> {
    this.store.recoverExpiredJobs();
    const job = this.store.claimNextJob(this.leaseMs);
    if (!job) return false;

    const ownership = [job.deviceId, job.agentId, job.registryWorkspaceId];
    const hasOwnership = ownership.some(value => value !== null);
    if (hasOwnership) {
      const completeOwnership = ownership.every(
        value => typeof value === "string" && value.length > 0
      );
      const authorized = completeOwnership && this.registry !== undefined &&
        revalidateQueuedDeviceJob(this.registry, {
          deviceId: job.deviceId!,
          agentId: job.agentId!,
          workspaceId: job.registryWorkspaceId!,
          workspace: job.workspace,
          jobKind: job.kind
        });
      if (!authorized) {
        this.store.failJob(job.id, "Device authorization is missing, revoked, or no longer grants this operation.", {
          authorization_denied: true
        });
        return true;
      }
    }

    let leaseLost = false;
    let authorizationRevoked = false;
    const abortController = new AbortController();
    const heartbeat = setInterval(() => {
      if (leaseLost) return;
      try {
        if (hasOwnership && (
          !completeOwnership ||
          this.registry === undefined ||
          !revalidateQueuedDeviceJob(this.registry, {
            deviceId: job.deviceId!,
            agentId: job.agentId!,
            workspaceId: job.registryWorkspaceId!,
            workspace: job.workspace,
            jobKind: job.kind
          })
        )) {
          authorizationRevoked = true;
          leaseLost = true;
          abortController.abort();
          try {
            this.store.failJob(job.id,
              "Device authorization was revoked while the job was running.",
              { authorization_denied: true });
          } catch {
            // The lease may already have been lost; never finalize stale work.
          }
          return;
        }
        this.store.heartbeatJob(job.id, this.leaseMs);
      } catch {
        leaseLost = true;
        abortController.abort();
      }
    }, this.heartbeatIntervalMs);

    try {
      const rawResult = await this.dispatcher(job, abortController.signal);
      const result = resultObject(rawResult);
      if (leaseLost || abortController.signal.aborted) return true;

      if (typeof result.exit_code === "number" && result.exit_code !== 0) {
        const detail = String(result.stderr ?? result.stdout ?? "Operation failed.");
        this.store.failJob(job.id, detail || "Operation failed.", result);
      } else {
        this.store.completeJob(job.id, result);
      }
    } catch (error) {
      if (!leaseLost && !authorizationRevoked) {
        try {
          this.store.failJob(job.id, errorMessage(error), {
            dispatch_error: errorMessage(error)
          });
        } catch {
          // A lost or expired lease must not be finalized by this worker.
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
        // A transient SQLite or filesystem error must not permanently stop polling.
      }
      if (!processed && !this.stopping) {
        await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
      }
    }
  }
}
