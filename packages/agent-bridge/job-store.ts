import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type AgentWorkspace = "mahfal-tools" | "mahfal-ai";
export type JobKind = "inspect" | "edit" | "test" | "build" | "diagnose";
export type JobStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled";
export type ApprovalAction =
  | "git_push"
  | "git_merge"
  | "deploy"
  | "delete"
  | "secret_change"
  | "outside_workspace";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface EnqueueJobInput {
  kind: JobKind;
  workspace: AgentWorkspace;
  payload: Record<string, unknown>;
  deviceId?: string;
  agentId?: string;
  registryWorkspaceId?: string;
}

export interface AgentJob {
  id: string;
  kind: JobKind;
  workspace: AgentWorkspace;
  payload: Record<string, unknown>;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  leaseUntil: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  deviceId: string | null;
  agentId: string | null;
  registryWorkspaceId: string | null;
}

export interface AgentApproval {
  id: string;
  jobId: string;
  action: ApprovalAction;
  details: Record<string, unknown>;
  status: ApprovalStatus;
  requestedAt: string;
  decidedAt: string | null;
  actor: string | null;
}

const JOB_KINDS = new Set<JobKind>([
  "inspect", "edit", "test", "build", "diagnose"
]);
const WORKSPACES = new Set<AgentWorkspace>([
  "mahfal-tools", "mahfal-ai"
]);
const APPROVAL_ACTIONS = new Set<ApprovalAction>([
  "git_push", "git_merge", "deploy", "delete",
  "secret_change", "outside_workspace"
]);

function encodeObject(value: unknown, maxBytes: number): string {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new Error("A JSON object is required.");
  }

  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new Error("Payload must be JSON serializable.");
  }

  if (Buffer.byteLength(encoded, "utf8") > maxBytes) {
    throw new Error("Payload exceeds the permitted size.");
  }

  return encoded;
}

function asJob(row: Record<string, unknown> | undefined): AgentJob | null {
  if (!row) return null;
  return {
    id: String(row.id),
    kind: row.kind as JobKind,
    workspace: row.workspace as AgentWorkspace,
    payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
    status: row.status as JobStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    leaseUntil: row.lease_until === null ? null : String(row.lease_until),
    error: row.error === null ? null : String(row.error),
    result: row.result_json === null || row.result_json === undefined
      ? null
      : JSON.parse(String(row.result_json)) as Record<string, unknown>,
    deviceId: row.device_id == null ? null : String(row.device_id),
    agentId: row.agent_id == null ? null : String(row.agent_id),
    registryWorkspaceId: row.registry_workspace_id == null
      ? null
      : String(row.registry_workspace_id)
  };
}

function asApproval(
  row: Record<string, unknown> | undefined
): AgentApproval | null {
  if (!row) return null;
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    action: row.action as ApprovalAction,
    details: JSON.parse(String(row.details)) as Record<string, unknown>,
    status: row.status as ApprovalStatus,
    requestedAt: String(row.requested_at),
    decidedAt: row.decided_at === null ? null : String(row.decided_at),
    actor: row.actor === null ? null : String(row.actor)
  };
}

/**
 * Durable queue and approval ledger. This class stores jobs only; it never
 * executes shell commands, edits files, or performs Git/deployment actions.
 */
export class AgentJobStore {
  private readonly db: DatabaseSync;

  constructor(databasePath = resolve(
    process.env.MAHFAL_AGENT_DB ??
    `${homedir()}/.mahfal-tools/agent-bridge.sqlite`
  )) {
    const path = resolve(databasePath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        workspace TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        lease_until TEXT,
        error TEXT,
        result_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_jobs_status_created
        ON agent_jobs(status, created_at);
      CREATE TABLE IF NOT EXISTS agent_approvals (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES agent_jobs(id),
        action TEXT NOT NULL,
        details TEXT NOT NULL,
        status TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        decided_at TEXT,
        actor TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_approvals_job
        ON agent_approvals(job_id, requested_at);
      CREATE TABLE IF NOT EXISTS agent_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT,
        event TEXT NOT NULL,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Upgrade databases created by an earlier bridge revision.
    const columns = this.db.prepare("PRAGMA table_info(agent_jobs)")
      .all() as Array<Record<string, unknown>>;
    if (!columns.some(column => column.name === "lease_until")) {
      this.db.exec("ALTER TABLE agent_jobs ADD COLUMN lease_until TEXT;");
    }
    if (!columns.some(column => column.name === "result_json")) {
      this.db.exec("ALTER TABLE agent_jobs ADD COLUMN result_json TEXT;");
    }
    // Nullable ownership columns keep pre-existing local jobs compatible.
    const migratedColumns = this.db.prepare("PRAGMA table_info(agent_jobs)")
      .all() as Array<Record<string, unknown>>;
    if (!migratedColumns.some(column => column.name === "device_id")) {
      this.db.exec("ALTER TABLE agent_jobs ADD COLUMN device_id TEXT;");
    }
    if (!migratedColumns.some(column => column.name === "agent_id")) {
      this.db.exec("ALTER TABLE agent_jobs ADD COLUMN agent_id TEXT;");
    }
    if (!migratedColumns.some(column => column.name === "registry_workspace_id")) {
      this.db.exec("ALTER TABLE agent_jobs ADD COLUMN registry_workspace_id TEXT;");
    }
  }

  private audit(jobId: string | null, event: string, details: object): void {
    this.db.prepare(
      "INSERT INTO agent_audit(job_id,event,details,created_at) VALUES(?,?,?,?)"
    ).run(jobId, event, JSON.stringify(details), new Date().toISOString());
  }

  enqueueJob(input: EnqueueJobInput): AgentJob {
    if (!JOB_KINDS.has(input.kind)) throw new Error("Unsupported job kind.");
    if (!WORKSPACES.has(input.workspace)) throw new Error("Unsupported workspace.");
    const ownership = [input.deviceId, input.agentId, input.registryWorkspaceId];
    const hasOwnership = ownership.some(value => value !== undefined);
    if (hasOwnership && ownership.some(value =>
      typeof value !== "string" || !value.trim() || value.length > 160
    )) {
      throw new Error("Device-backed jobs require complete valid ownership metadata.");
    }
    const payload = encodeObject(input.payload, 64 * 1024);
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO agent_jobs
        (id,kind,workspace,payload,status,created_at,updated_at,error,
         device_id,agent_id,registry_workspace_id)
      VALUES(?,?,?,?,?,?,?,NULL,?,?,?)
    `).run(
      id, input.kind, input.workspace, payload, "queued", now, now,
      hasOwnership ? input.deviceId! : null,
      hasOwnership ? input.agentId! : null,
      hasOwnership ? input.registryWorkspaceId! : null
    );
    this.audit(id, "job_queued", {
      kind: input.kind,
      workspace: input.workspace,
      deviceBacked: hasOwnership
    });
    return this.getJob(id)!;
  }

  getJob(id: string): AgentJob | null {
    const row = this.db.prepare(
      "SELECT * FROM agent_jobs WHERE id = ?"
    ).get(id) as Record<string, unknown> | undefined;
    return asJob(row);
  }

  listJobs(limit = 50): AgentJob[] {
    const safeLimit = Number.isInteger(limit)
      ? Math.max(1, Math.min(limit, 100))
      : 50;
    const rows = this.db.prepare(
      "SELECT * FROM agent_jobs ORDER BY created_at DESC LIMIT ?"
    ).all(safeLimit) as Record<string, unknown>[];
    return rows.map(row => asJob(row)!);
  }

  claimNextJob(leaseMs = 60_000): AgentJob | null {
    if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 3_600_000) {
      throw new Error("Lease duration must be between 5 seconds and 1 hour.");
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.db.prepare(
        "SELECT * FROM agent_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1"
      ).get() as Record<string, unknown> | undefined;

      if (!row) {
        this.db.exec("COMMIT;");
        return null;
      }

      const nowDate = new Date();
      const now = nowDate.toISOString();
      const leaseUntil = new Date(nowDate.getTime() + leaseMs).toISOString();
      const changed = this.db.prepare(
        "UPDATE agent_jobs SET status='running',updated_at=?,lease_until=? WHERE id=? AND status='queued'"
      ).run(now, leaseUntil, String(row.id));

      if (Number(changed.changes) !== 1) {
        this.db.exec("ROLLBACK;");
        return null;
      }

      this.audit(String(row.id), "job_started", {});
      this.db.exec("COMMIT;");
      return this.getJob(String(row.id));
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  requestApproval(
    jobId: string,
    action: ApprovalAction,
    details: Record<string, unknown>
  ): AgentApproval {
    if (!APPROVAL_ACTIONS.has(action)) throw new Error("Unsupported approval action.");
    const encoded = encodeObject(details, 8 * 1024);
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      // Prefer the specific duplicate-approval error when the job is already paused.
      const pending = this.db.prepare(
        "SELECT id FROM agent_approvals WHERE job_id=? AND status='pending' LIMIT 1"
      ).get(jobId);
      if (pending) throw new Error("This job already has a pending approval.");

      const job = this.getJob(jobId);
      if (!job || !["queued", "running"].includes(job.status)) {
        throw new Error("Job cannot request approval in its current state.");
      }

      this.db.prepare(`
        INSERT INTO agent_approvals
          (id,job_id,action,details,status,requested_at,decided_at,actor)
        VALUES(?,?,?,?,?,?,NULL,NULL)
      `).run(id, jobId, action, encoded, "pending", now);
      this.db.prepare(
        "UPDATE agent_jobs SET status='awaiting_approval',updated_at=?,lease_until=NULL WHERE id=?"
      ).run(now, jobId);
      this.audit(jobId, "approval_requested", { approvalId: id, action });
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
    return this.getApproval(id)!;
  }

  getApproval(id: string): AgentApproval | null {
    const row = this.db.prepare(
      "SELECT * FROM agent_approvals WHERE id=?"
    ).get(id) as Record<string, unknown> | undefined;
    return asApproval(row);
  }

  listApprovals(jobId: string): AgentApproval[] {
    const rows = this.db.prepare(
      "SELECT * FROM agent_approvals WHERE job_id=? ORDER BY requested_at ASC"
    ).all(jobId) as Record<string, unknown>[];
    return rows.map(row => asApproval(row)!);
  }

  decideApproval(
    approvalId: string,
    decision: "approved" | "rejected",
    actor = "user"
  ): AgentApproval {
    if (!["approved", "rejected"].includes(decision)) {
      throw new Error("Invalid approval decision.");
    }
    if (!actor.trim() || actor.length > 80) throw new Error("Invalid approval actor.");

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const approval = this.getApproval(approvalId);
      if (!approval || approval.status !== "pending") {
        throw new Error("Approval is missing or has already been decided.");
      }
      const job = this.getJob(approval.jobId);
      if (!job || job.status !== "awaiting_approval") {
        throw new Error("The associated job is not awaiting approval.");
      }

      const now = new Date().toISOString();
      this.db.prepare(
        "UPDATE agent_approvals SET status=?,decided_at=?,actor=? WHERE id=? AND status='pending'"
      ).run(decision, now, actor, approvalId);
      this.db.prepare(
        "UPDATE agent_jobs SET status=?,updated_at=?,error=?,lease_until=NULL WHERE id=?"
      ).run(
        decision === "approved" ? "queued" : "cancelled",
        now,
        decision === "rejected" ? "Required approval was rejected." : null,
        approval.jobId
      );
      this.audit(approval.jobId, "approval_decided", {
        approvalId, decision, actor
      });
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
    return this.getApproval(approvalId)!;
  }

  heartbeatJob(jobId: string, leaseMs = 60_000): AgentJob {
    if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 3_600_000) {
      throw new Error("Lease duration must be between 5 seconds and 1 hour.");
    }
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const leaseUntil = new Date(nowDate.getTime() + leaseMs).toISOString();
    const result = this.db.prepare(
      "UPDATE agent_jobs SET updated_at=?,lease_until=? WHERE id=? AND status='running'"
    ).run(now, leaseUntil, jobId);
    if (Number(result.changes) !== 1) {
      throw new Error("Only a running job can renew its lease.");
    }
    this.audit(jobId, "job_heartbeat", { leaseUntil });
    return this.getJob(jobId)!;
  }

  recoverExpiredJobs(at = new Date()): string[] {
    const now = at.toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const rows = this.db.prepare(
        "SELECT id FROM agent_jobs WHERE status='running' AND lease_until IS NOT NULL AND lease_until<=?"
      ).all(now) as Array<Record<string, unknown>>;
      const ids = rows.map(row => String(row.id));
      for (const id of ids) {
        this.db.prepare(
          "UPDATE agent_jobs SET status='queued',updated_at=?,lease_until=NULL WHERE id=? AND status='running'"
        ).run(now, id);
        this.audit(id, "job_recovered_after_lease_expiry", {});
      }
      this.db.exec("COMMIT;");
      return ids;
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  completeJob(jobId: string, result: Record<string, unknown> = {}): AgentJob {
    return this.finishJob(jobId, "completed", null, result);
  }

  failJob(
    jobId: string,
    message: string,
    result: Record<string, unknown> = {}
  ): AgentJob {
    if (!message.trim()) throw new Error("A failure message is required.");
    return this.finishJob(jobId, "failed", message.slice(0, 1000), result);
  }

  private finishJob(
    jobId: string,
    status: "completed" | "failed",
    error: string | null,
    resultData: Record<string, unknown>
  ): AgentJob {
    const encodedResult = encodeObject(resultData, 64 * 1024);
    const now = new Date().toISOString();
    const result = this.db.prepare(
      "UPDATE agent_jobs SET status=?,updated_at=?,error=?,result_json=?,lease_until=NULL WHERE id=? AND status='running'"
    ).run(status, now, error, encodedResult, jobId);
    if (Number(result.changes) !== 1) {
      throw new Error("Only a running job can be completed or failed.");
    }
    this.audit(jobId, status === "completed" ? "job_completed" : "job_failed", {
      error
    });
    return this.getJob(jobId)!;
  }

  cancelJob(jobId: string): AgentJob {
    const now = new Date().toISOString();
    const result = this.db.prepare(
      "UPDATE agent_jobs SET status='cancelled',updated_at=?,lease_until=NULL WHERE id=? AND status IN ('queued','awaiting_approval')"
    ).run(now, jobId);
    if (Number(result.changes) !== 1) {
      throw new Error("Only queued or approval-waiting jobs can be cancelled.");
    }
    this.audit(jobId, "job_cancelled", {});
    return this.getJob(jobId)!;
  }

  listAudit(jobId: string, limit = 100): Array<{
    id: number;
    event: string;
    details: Record<string, unknown>;
    createdAt: string;
  }> {
    const safeLimit = Number.isInteger(limit)
      ? Math.max(1, Math.min(limit, 200))
      : 100;
    const rows = this.db.prepare(
      "SELECT id,event,details,created_at FROM agent_audit WHERE job_id=? ORDER BY id ASC LIMIT ?"
    ).all(jobId, safeLimit) as Record<string, unknown>[];
    return rows.map(row => ({
      id: Number(row.id),
      event: String(row.event),
      details: JSON.parse(String(row.details)) as Record<string, unknown>,
      createdAt: String(row.created_at)
    }));
  }

  close(): void {
    this.db.close();
  }
}
