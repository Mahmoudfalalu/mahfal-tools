import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeviceRegistry } from "../packages/agent-bridge/device-registry.js";

describe("DeviceRegistry", () => {
  let directory: string;
  let databasePath: string;
  let workspaceRoot: string;
  let registry: DeviceRegistry;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "mahfal-device-registry-"));
    databasePath = join(directory, "bridge.sqlite");
    workspaceRoot = join(directory, "workspace");
    mkdirSync(workspaceRoot);
    registry = new DeviceRegistry(databasePath);
  });

  afterEach(() => {
    registry.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function pair(name = "Test phone") {
    const request = registry.createPairingRequest({
      deviceName: name,
      platform: "termux"
    });
    return registry.pairDevice(request.code);
  }

  it("keeps the database private and rejects database symlinks", () => {
    expect(statSync(databasePath).mode & 0o777).toBe(0o600);
    const link = join(directory, "database-link.sqlite");
    symlinkSync(join(directory, "missing.sqlite"), link);
    expect(() => new DeviceRegistry(link)).toThrow(
      "Database path must be a regular file, not a symbolic link."
    );
  });

  it("pairs a device with a one-time code", () => {
    const request = registry.createPairingRequest({
      deviceName: "Android test",
      platform: "termux"
    });
    const paired = registry.pairDevice(request.code);
    expect(paired.device.name).toBe("Android test");
    expect(paired.device.status).toBe("active");
    expect(paired.deviceToken).toHaveLength(43);
    expect(() => registry.pairDevice(request.code)).toThrow(
      "Pairing code is invalid, expired, or already used."
    );
  });

  it("rejects expired pairing codes", () => {
    const request = registry.createPairingRequest({
      deviceName: "Expired device",
      platform: "termux"
    });
    const codeHash = createHash("sha256")
      .update(request.code, "utf8")
      .digest("hex");
    const db = new DatabaseSync(databasePath);
    db.prepare(
      "UPDATE bridge_pairing_codes SET expires_at=? WHERE code_hash=?"
    ).run(new Date(Date.now() - 1_000).toISOString(), codeHash);
    db.close();
    expect(() => registry.pairDevice(request.code)).toThrow(
      "Pairing code is invalid, expired, or already used."
    );
  });

  it("authenticates a paired device and rejects an incorrect token", () => {
    const paired = pair();
    expect(registry.authenticateDevice(
      paired.device.id,
      paired.deviceToken
    ).lastSeenAt).toBeTruthy();
    expect(() => registry.authenticateDevice(
      paired.device.id,
      "incorrect-token"
    )).toThrow("Device authentication failed.");
  });

  it("revokes a device and prevents further authentication", () => {
    const paired = pair();
    expect(registry.revokeDevice(paired.device.id).status).toBe("revoked");
    expect(() => registry.authenticateDevice(
      paired.device.id,
      paired.deviceToken
    )).toThrow("Device is unknown or revoked.");
  });

  it("registers a workspace only for an active paired device", () => {
    const paired = pair();
    const workspace = registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "project",
      rootPath: workspaceRoot
    });
    expect(workspace.rootPath).toBe(workspaceRoot);
    expect(registry.listWorkspaces(paired.device.id)).toHaveLength(1);
  });

  it("rejects relative paths, missing paths and symlink roots", () => {
    const paired = pair();
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "relative",
      rootPath: "workspace"
    })).toThrow("Workspace root must be an absolute path.");
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "missing",
      rootPath: join(directory, "missing")
    })).toThrow();
    const link = join(directory, "workspace-link");
    symlinkSync(workspaceRoot, link);
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "linked",
      rootPath: link
    })).toThrow("Workspace root must be a real directory, not a symbolic link.");
  });

  it("rejects filesystem and home-directory roots", () => {
    const paired = pair();
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "filesystem",
      rootPath: "/"
    })).toThrow("Workspace root is too broad; register a project directory instead.");
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "home",
      rootPath: homedir()
    })).toThrow("Workspace root is too broad; register a project directory instead.");
  });

  it("enforces per-agent workspace scopes", () => {
    const paired = pair();
    const workspace = registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "project",
      rootPath: workspaceRoot
    });
    registry.grantAgentAccess({
      agentId: "pocketagent",
      workspaceId: workspace.id,
      scopes: ["read", "test"]
    });

    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "read"
    )).toBe(true);
    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "write"
    )).toBe(false);
    expect(registry.authorizeAgent(
      "other-agent", workspace.id, "read"
    )).toBe(false);
  });

  it("revokes grants and cascades device revocation to workspace access", () => {
    const paired = pair();
    const workspace = registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "project",
      rootPath: workspaceRoot
    });
    registry.grantAgentAccess({
      agentId: "pocketagent",
      workspaceId: workspace.id,
      scopes: ["read"]
    });
    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "read"
    )).toBe(true);

    registry.revokeAgentAccess("pocketagent", workspace.id);
    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "read"
    )).toBe(false);

    registry.grantAgentAccess({
      agentId: "pocketagent",
      workspaceId: workspace.id,
      scopes: ["read"]
    });
    registry.revokeDevice(paired.device.id);
    expect(registry.getWorkspace(workspace.id)?.status).toBe("revoked");
    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "read"
    )).toBe(false);
  });

  it("revokes a workspace and prevents new grants", () => {
    const paired = pair();
    const workspace = registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "project",
      rootPath: workspaceRoot
    });
    registry.grantAgentAccess({
      agentId: "pocketagent",
      workspaceId: workspace.id,
      scopes: ["read"]
    });
    expect(registry.revokeWorkspace(workspace.id).status).toBe("revoked");
    expect(registry.authorizeAgent(
      "pocketagent", workspace.id, "read"
    )).toBe(false);
    expect(() => registry.grantAgentAccess({
      agentId: "pocketagent",
      workspaceId: workspace.id,
      scopes: ["read"]
    })).toThrow("Workspace is missing or revoked.");
  });

  it("rejects invalid workspace names and empty scopes", () => {
    const paired = pair();
    const workspace = registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "project",
      rootPath: workspaceRoot
    });
    expect(() => registry.registerWorkspace({
      deviceId: paired.device.id,
      name: "../outside",
      rootPath: workspaceRoot
    })).toThrow("Workspace name may contain only letters, numbers, dot, underscore and dash.");
    expect(() => registry.grantAgentAccess({
      agentId: "agent",
      workspaceId: workspace.id,
      scopes: []
    })).toThrow("At least one workspace scope is required.");
  });
});
