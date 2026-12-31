import type { AgentJob } from "./job-store.js";
import { dispatchAgentJob } from "./dispatcher.js";
import {
  RemoteAgentRelayClient,
  type RemoteRelayJob
} from "./remote-client.js";
import {
  getRemoteWorkerStatusPath,
  sanitizeRemoteWorkerError,
  writeRemoteWorkerStatus,
  type RemoteWorkerStatus
} from "./remote-status.js";

export interface RemoteAgentBridgeWorkerOptions {
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  statusPath?: string;
}

export type RemoteAgentJobDispatcher = (job: AgentJob, signal?: AbortSignal) => Promise<unknown>;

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
    result: job.result,
    deviceId: job.device_id ?? null,
    agentId: job.agent_id ?? null,
    registryWorkspaceId: job.registry_workspace_id ?? null
  };
}

/**
 * Polls the hosted relay over outbound HTTPS and executes only the existing
 * fixed Agent Bridge dispatcher. It does not open a listener or access the
 * remote database directly. Diagnostics are written to a private local file.
 */
export class RemoteAgentBridgeWorker {
  private stopping = false;
  private loopPromise: Promise<void> | null = null;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly statusPath: string;
  private status: RemoteWorkerStatus;

  constructor(
    private readonly client: RemoteAgentRelayClient,
    private readonly dispatcher: RemoteAgentJobDispatcher = dispatchAgentJob,
    options: RemoteAgentBridgeWorkerOptions = {}
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs;
    this.statusPath = options.statusPath ?? getRemoteWorkerStatusPath();

    if (!Number.isInteger(this.pollIntervalMs) ||
        this.pollIntervalMs < 1_000 || this.pollIntervalMs > 60_000) {
      throw new Error("Remote poll interval must be between 1 and 60 seconds.");
    }
    if (!Number.isInteger(this.heartbeatIntervalMs) ||
        this.heartbeatIntervalMs < 1_000 || this.heartbeatIntervalMs >= 60_000) {
      throw new Error("Remote heartbeat interval must be between 1 and 59 seconds.");
    }

    const now = new Date().toISOString();
    this.status = {
      state: "stopped",
      pid: process.pid,
      startedAt: now,
      updatedAt: now,
      pollIntervalMs: this.pollIntervalMs,
      heartbeatIntervalMs: this.heartbeatIntervalMs,
      lastPollAttemptAt: null,
      lastSuccessfulPollAt: null,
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

  private updateStatus(patch: Partial<RemoteWorkerStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    try {
      writeRemoteWorkerStatus(this.status, this.statusPath);
    } catch (error) {
      // Diagnostics must never prevent a job from being handled safely.
      process.stderr.write(
        `Remote Agent Bridge: unable to write diagnostics: ${sanitizeRemoteWorkerError(error)}\n`
      );
    }
  }

  async runOnce(): Promise<boolean> {
    this.updateStatus({ lastPollAttemptAt: new Date().toISOString() });

    let remoteJob: RemoteRelayJob | null;
    try {
      remoteJob = await this.client.claim();
    } catch (error) {
      const message = sanitizeRemoteWorkerError(error);
      this.updateStatus({
        state: "degraded",
        lastError: message,
        consecutiveFailures: this.status.consecutiveFailures + 1,
        totalFailures: this.status.totalFailures + 1
      });
      throw error;
    }

    this.updateStatus({
      state: "connected",
      lastSuccessfulPollAt: new Date().toISOString(),
      lastError: null,
      consecutiveFailures: 0
    });

    if (!remoteJob) return false;

    let job: AgentJob;
    try {
      job = toAgentJob(remoteJob);
    } catch (error) {
      const message = sanitizeRemoteWorkerError(error);
      this.updateStatus({
        state: "degraded",
        lastError: message,
        consecutiveFailures: this.status.consecutiveFailures + 1,
        totalFailures: this.status.totalFailures + 1
      });
      throw error;
    }

    this.updateStatus({ currentJobId: job.id });

    // Hosted authorization is authoritative for remote jobs. The worker asks
    // the relay to revalidate the current device, workspace, grant and lease.
    const ownership = [job.deviceId, job.agentId, job.registryWorkspaceId];
    const completeOwnership = ownership.every(
      value => typeof value === "string" && value.length > 0
    );
    let authorized = false;
    if (completeOwnership) {
      try {
        authorized = await this.client.authorize(job.id);
      } catch (error) {
        const message = sanitizeRemoteWorkerError(error);
        this.updateStatus({
          state: "degraded",
          lastError: message,
          consecutiveFailures: this.status.consecutiveFailures + 1,
          totalFailures: this.status.totalFailures + 1
        });
        throw error;
      }
    }
    if (!authorized) {
      const message = "Remote job authorization is missing, revoked, or no longer grants this operation.";
      try {
        await this.client.fail(job.id, message, { authorization_denied: true });
      } finally {
        this.updateStatus({
          currentJobId: null,
          jobsProcessed: this.status.jobsProcessed + 1,
          lastJobFinishedAt: new Date().toISOString(),
          lastJobOutcome: "failed",
          lastJobError: message
        });
      }
      return true;
    }

    let leaseLost = false;
    let heartbeatRunning = false;
    const abortController = new AbortController();
    let jobOutcome: "completed" | "failed" | "lease_lost" = "completed";
    let jobError: string | null = null;

    const heartbeat = setInterval(() => {
      if (heartbeatRunning || leaseLost) return;
      heartbeatRunning = true;
      void this.client.heartbeat(job.id)
        .then(() => {
          this.updateStatus({
            lastHeartbeatAt: new Date().toISOString(),
            lastHeartbeatError: null
          });
        })
        .catch(error => {
          leaseLost = true;
          abortController.abort();
          const message = sanitizeRemoteWorkerError(error);
          this.updateStatus({
            state: "degraded",
            lastError: message,
            lastHeartbeatError: message,
            heartbeatFailures: this.status.heartbeatFailures + 1,
            consecutiveFailures: this.status.consecutiveFailures + 1,
            totalFailures: this.status.totalFailures + 1
          });
        })
        .finally(() => { heartbeatRunning = false; });
    }, this.heartbeatIntervalMs);

    try {
      const result = resultObject(await this.dispatcher(job, abortController.signal));
      if (leaseLost) {
        jobOutcome = "lease_lost";
      } else if (typeof result.exit_code === "number" && result.exit_code !== 0) {
        jobOutcome = "failed";
        jobError = sanitizeRemoteWorkerError(
          String(result.stderr ?? result.stdout ?? "Operation failed.")
        );
        await this.client.fail(job.id, jobError, result);
      } else {
        await this.client.complete(job.id, result);
      }
    } catch (error) {
      jobOutcome = leaseLost ? "lease_lost" : "failed";
      if (!leaseLost) {
        jobError = sanitizeRemoteWorkerError(error);
        try {
          await this.client.fail(job.id, jobError, {
            dispatch_error: jobError
          });
        } catch (finalizeError) {
          const finalMessage = sanitizeRemoteWorkerError(finalizeError);
          this.updateStatus({
            state: "degraded",
            lastError: finalMessage,
            consecutiveFailures: this.status.consecutiveFailures + 1,
            totalFailures: this.status.totalFailures + 1
          });
          jobError = finalMessage;
        }
      }
    } finally {
      clearInterval(heartbeat);
      this.updateStatus({
        currentJobId: null,
        jobsProcessed: this.status.jobsProcessed + 1,
        lastJobFinishedAt: new Date().toISOString(),
        lastJobOutcome: jobOutcome,
        lastJobError: jobError
      });
    }

    return true;
  }

  start(): Promise<void> {
    if (this.loopPromise) return this.loopPromise;
    this.stopping = false;
    this.updateStatus({
      state: "starting",
      pid: process.pid,
      startedAt: new Date().toISOString(),
      lastError: null
    });
    this.loopPromise = this.runLoop().finally(() => {
      this.loopPromise = null;
      this.updateStatus({ state: "stopped", currentJobId: null });
    });
    return this.loopPromise;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.loopPromise;
    if (!this.loopPromise) {
      this.updateStatus({ state: "stopped", currentJobId: null });
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.stopping) {
      let processed = false;
      try {
        processed = await this.runOnce();
      } catch {
        // runOnce records the failure; keep retrying after transient errors.
      }
      if (!processed && !this.stopping) {
        await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
      }
    }
  }
}
