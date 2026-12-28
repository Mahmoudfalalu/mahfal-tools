import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import {
  chmodSync,
   lstatSync,
  mkdirSync,
  realpathSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep, parse } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type DeviceStatus = "active" | "revoked";
export type WorkspaceStatus = "active" | "revoked";
export type WorkspaceScope = "read" | "write" | "test" | "build" | "diagnose";

export interface DeviceRecord {
  id: string;
  name: string;
  platform: string;
  status: DeviceStatus;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface WorkspaceRecord {
  id: string;
  deviceId: string;
  name: string;
  rootPath: string;
  status: WorkspaceStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PairingRequest {
  code: string;
  expiresAt: string;
}

const SCOPES = new Set<WorkspaceScope>([
  "read", "write", "test", "build", "diagnose"
]);

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function validText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`Invalid ${label}.`);
  }
  return value.trim();
}

function asDevice(row: Record<string, unknown> | undefined): DeviceRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    platform: String(row.platform),
    status: row.status as DeviceStatus,
    createdAt: String(row.created_at),
    lastSeenAt: row.last_seen_at === null ? null : String(row.last_seen_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at)
  };
}

function asWorkspace(
  row: Record<string, unknown> | undefined
): WorkspaceRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    name: String(row.name),
    rootPath: String(row.root_path),
    status: row.status as WorkspaceStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

/**
 * Device identity, one-time pairing, workspace registration and per-agent
 * grants. Pairing codes and device tokens are never stored in plaintext.
 *
 * This registry grants metadata-level access only. Callers must still use the
 * fixed-operation dispatcher and re-check the required scope for every job.
 */
export class DeviceRegistry {
  private readonly db: DatabaseSync;

  constructor(databasePath = resolve(
    process.env.MAHFAL_AGENT_DB ??
    `${homedir()}/.mahfal-tools/agent-bridge.sqlite`
  )) {
    const path = resolve(databasePath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error("Database path must be a regular file, not a symbolic link.");
      }
      chmodSync(path, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bridge_devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked')),
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_bridge_devices_status
        ON bridge_devices(status);
      CREATE TABLE IF NOT EXISTS bridge_pairing_codes (
        code_hash TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        platform TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS bridge_workspaces (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES bridge_devices(id),
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(device_id, name),
        UNIQUE(device_id, root_path)
      );
      CREATE INDEX IF NOT EXISTS idx_bridge_workspaces_device
        ON bridge_workspaces(device_id, status);
      CREATE TABLE IF NOT EXISTS bridge_agent_grants (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES bridge_workspaces(id),
        scopes_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        UNIQUE(agent_id, workspace_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bridge_grants_agent
        ON bridge_agent_grants(agent_id, revoked_at);
    `);
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    let transactionOpen = true;
    try {
      const result = operation();
      this.db.exec("COMMIT;");
      transactionOpen = false;
      return result;
    } catch (error) {
      if (transactionOpen) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {
          // Preserve the original operation/commit error.
        }
      }
      throw error;
    }
  }

  createPairingRequest(input: {
    deviceName: string;
    platform: string;
    ttlMs?: number;
  }): PairingRequest {
    const deviceName = validText(input.deviceName, "device name", 80);
    const platform = validText(input.platform, "platform", 40);
    const ttlMs = input.ttlMs ?? 5 * 60_000;
    if (!Number.isInteger(ttlMs) || ttlMs < 30_000 || ttlMs > 15 * 60_000) {
      throw new Error("Pairing expiry must be between 30 seconds and 15 minutes.");
    }

    const code = randomBytes(32).toString("base64url");
    const nowDate = new Date();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(nowDate.getTime() + ttlMs).toISOString();
    this.db.prepare(`
      INSERT INTO bridge_pairing_codes
        (code_hash,device_name,platform,created_at,expires_at,consumed_at)
      VALUES(?,?,?,?,?,NULL)
    `).run(digest(code), deviceName, platform, createdAt, expiresAt);
    return { code, expiresAt };
  }

  /** Consume a pairing code once. The returned device token is shown only once. */
  pairDevice(code: string): { device: DeviceRecord; deviceToken: string } {
    const suppliedCode = validText(code, "pairing code", 128);
    const codeHash = digest(suppliedCode);
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT * FROM bridge_pairing_codes WHERE code_hash=? AND consumed_at IS NULL"
      ).get(codeHash) as Record<string, unknown> | undefined;
      if (!row || new Date(String(row.expires_at)).getTime() <= Date.now()) {
        throw new Error("Pairing code is invalid, expired, or already used.");
      }

      const deviceId = randomUUID();
      const deviceToken = randomBytes(32).toString("base64url");
      const now = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO bridge_devices
          (id,name,platform,token_hash,status,created_at,last_seen_at,revoked_at)
        VALUES(?,?,?,?, 'active', ?,NULL,NULL)
      `).run(
        deviceId,
        String(row.device_name),
        String(row.platform),
        digest(deviceToken),
        now
      );
      const consumed = this.db.prepare(
        "UPDATE bridge_pairing_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL"
      ).run(now, codeHash);
      if (Number(consumed.changes) !== 1) {
        throw new Error("Pairing code has already been consumed.");
      }
      return {
        device: this.getDevice(deviceId)!,
        deviceToken
      };
    });
  }

  getDevice(deviceId: string): DeviceRecord | null {
    const row = this.db.prepare(
      "SELECT id,name,platform,status,created_at,last_seen_at,revoked_at FROM bridge_devices WHERE id=?"
    ).get(deviceId) as Record<string, unknown> | undefined;
    return asDevice(row);
  }

  listDevices(): DeviceRecord[] {
    const rows = this.db.prepare(
      "SELECT id,name,platform,status,created_at,last_seen_at,revoked_at FROM bridge_devices ORDER BY created_at DESC"
    ).all() as Record<string, unknown>[];
    return rows.map(row => asDevice(row)!);
  }

  authenticateDevice(deviceId: string, deviceToken: string): DeviceRecord {
    const token = validText(deviceToken, "device token", 256);
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT token_hash FROM bridge_devices WHERE id=? AND status='active'"
      ).get(deviceId) as Record<string, unknown> | undefined;
      if (!row) throw new Error("Device is unknown or revoked.");

      const expected = Buffer.from(String(row.token_hash), "hex");
      const actual = Buffer.from(digest(token), "hex");
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw new Error("Device authentication failed.");
      }

      const updated = this.db.prepare(
        "UPDATE bridge_devices SET last_seen_at=? WHERE id=? AND status='active'"
      ).run(new Date().toISOString(), deviceId);
      if (Number(updated.changes) !== 1) {
        throw new Error("Device is unknown or revoked.");
      }
      return this.getDevice(deviceId)!;
    });
  }

  revokeDevice(deviceId: string): DeviceRecord {
    return this.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.prepare(
        "UPDATE bridge_devices SET status='revoked',revoked_at=? WHERE id=? AND status='active'"
      ).run(now, deviceId);
      if (Number(result.changes) !== 1) {
        throw new Error("Device does not exist or is already revoked.");
      }
      this.db.prepare(
        "UPDATE bridge_workspaces SET status='revoked',updated_at=? WHERE device_id=? AND status='active'"
      ).run(now, deviceId);
      this.db.prepare(
        "UPDATE bridge_agent_grants SET revoked_at=? WHERE workspace_id IN (SELECT id FROM bridge_workspaces WHERE device_id=?) AND revoked_at IS NULL"
      ).run(now, deviceId);
      return this.getDevice(deviceId)!;
    });
  }

  registerWorkspace(input: {
    deviceId: string;
    name: string;
    rootPath: string;
  }): WorkspaceRecord {
    const name = validText(input.name, "workspace name", 48);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
      throw new Error("Workspace name may contain only letters, numbers, dot, underscore and dash.");
    }
    if (typeof input.rootPath !== "string" || !isAbsolute(input.rootPath)) {
      throw new Error("Workspace root must be an absolute path.");
    }
    const root = resolve(input.rootPath);
    const info = lstatSync(root);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Workspace root must be a real directory, not a symbolic link.");
    }
    const canonicalRoot = realpathSync(root);
    const home = realpathSync(homedir());
    const relativeHome = relative(canonicalRoot, home);
    const containsHome = relativeHome === "" ||
      (relativeHome !== ".." &&
        !relativeHome.startsWith(`..${sep}`) &&
        !isAbsolute(relativeHome));
    if (canonicalRoot === parse(canonicalRoot).root || containsHome) {
      throw new Error("Workspace root is too broad; register a project directory instead.");
    }

    return this.transaction(() => {
      const device = this.getDevice(input.deviceId);
      if (!device || device.status !== "active") {
        throw new Error("An active paired device is required.");
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO bridge_workspaces
          (id,device_id,name,root_path,status,created_at,updated_at)
        VALUES(?,?,?,?, 'active', ?,?)
      `).run(id, input.deviceId, name, canonicalRoot, now, now);
      return this.getWorkspace(id)!;
    });
  }

  getWorkspace(workspaceId: string): WorkspaceRecord | null {
    const row = this.db.prepare(
      "SELECT * FROM bridge_workspaces WHERE id=?"
    ).get(workspaceId) as Record<string, unknown> | undefined;
    return asWorkspace(row);
  }

  listWorkspaces(deviceId: string): WorkspaceRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM bridge_workspaces WHERE device_id=? ORDER BY created_at ASC"
    ).all(deviceId) as Record<string, unknown>[];
    return rows.map(row => asWorkspace(row)!);
  }

  revokeWorkspace(workspaceId: string): WorkspaceRecord {
    return this.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.prepare(
        "UPDATE bridge_workspaces SET status='revoked',updated_at=? WHERE id=? AND status='active'"
      ).run(now, workspaceId);
      if (Number(result.changes) !== 1) {
        throw new Error("Workspace does not exist or is already revoked.");
      }
      this.db.prepare(
        "UPDATE bridge_agent_grants SET revoked_at=? WHERE workspace_id=? AND revoked_at IS NULL"
      ).run(now, workspaceId);
      return this.getWorkspace(workspaceId)!;
    });
  }

  grantAgentAccess(input: {
    agentId: string;
    workspaceId: string;
    scopes: WorkspaceScope[];
  }): string {
    return this.transaction(() => {
      const agentId = validText(input.agentId, "agent identifier", 120);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(agentId)) {
        throw new Error("Invalid agent identifier.");
      }
      if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
        throw new Error("At least one workspace scope is required.");
      }
      const scopes = [...new Set(input.scopes)];
      if (scopes.some(scope => !SCOPES.has(scope))) {
        throw new Error("Unsupported workspace scope.");
      }
      const workspace = this.getWorkspace(input.workspaceId);
      if (!workspace || workspace.status !== "active") {
        throw new Error("Workspace is missing or revoked.");
      }
      const device = this.getDevice(workspace.deviceId);
      if (!device || device.status !== "active") {
        throw new Error("Workspace device is missing or revoked.");
      }

      const existing = this.db.prepare(
        "SELECT id FROM bridge_agent_grants WHERE agent_id=? AND workspace_id=?"
      ).get(agentId, input.workspaceId) as Record<string, unknown> | undefined;
      const now = new Date().toISOString();
      if (existing) {
        const id = String(existing.id);
        this.db.prepare(
          "UPDATE bridge_agent_grants SET scopes_json=?,created_at=?,revoked_at=NULL WHERE id=?"
        ).run(JSON.stringify(scopes), now, id);
        return id;
      }
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO bridge_agent_grants
          (id,agent_id,workspace_id,scopes_json,created_at,revoked_at)
        VALUES(?,?,?,?,?,NULL)
      `).run(id, agentId, input.workspaceId, JSON.stringify(scopes), now);
      return id;
    });
  }

  revokeAgentAccess(agentId: string, workspaceId: string): void {
    this.db.prepare(
      "UPDATE bridge_agent_grants SET revoked_at=? WHERE agent_id=? AND workspace_id=? AND revoked_at IS NULL"
    ).run(new Date().toISOString(), agentId, workspaceId);
  }

  authorizeAgent(
    agentId: string,
    workspaceId: string,
    requiredScope: WorkspaceScope
  ): boolean {
    if (!SCOPES.has(requiredScope)) return false;
    const row = this.db.prepare(`
      SELECT g.scopes_json
      FROM bridge_agent_grants g
      JOIN bridge_workspaces w ON w.id=g.workspace_id
      JOIN bridge_devices d ON d.id=w.device_id
      WHERE g.agent_id=? AND g.workspace_id=?
        AND g.revoked_at IS NULL
        AND w.status='active'
        AND d.status='active'
      LIMIT 1
    `).get(agentId, workspaceId) as Record<string, unknown> | undefined;
    if (!row) return false;
    try {
      const scopes = JSON.parse(String(row.scopes_json)) as unknown;
      return Array.isArray(scopes) && scopes.includes(requiredScope);
    } catch {
      return false;
    }
  }

  close(): void {
    this.db.close();
  }
}
