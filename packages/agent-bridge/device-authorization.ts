import type { AgentWorkspace, JobKind } from "./job-store.js";
import {
  DeviceRegistry,
  type DeviceRecord,
  type WorkspaceRecord,
  type WorkspaceScope
} from "./device-registry.js";
import { getWorkspaceRoot } from "../core/workspaces.js";

const JOB_SCOPE: Readonly<Record<JobKind, WorkspaceScope>> = {
  inspect: "read",
  diagnose: "diagnose",
  edit: "write",
  test: "test",
  build: "build"
};

export interface DeviceJobAuthorizationRequest {
  deviceId: string;
  deviceToken: string;
  agentId: string;
  workspaceId: string;
  jobKind: JobKind;
  workspace: AgentWorkspace;
}

export interface DeviceJobAuthorization {
  device: DeviceRecord;
  workspace: WorkspaceRecord;
  agentId: string;
  jobKind: JobKind;
  requiredScope: WorkspaceScope;
}

export function authorizeDeviceJob(
  registry: DeviceRegistry,
  request: DeviceJobAuthorizationRequest
): DeviceJobAuthorization {
  if (
    typeof request.agentId !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(request.agentId)
  ) {
    throw new Error("Invalid agent identifier.");
  }

  const requiredScope = JOB_SCOPE[request.jobKind];
  if (!requiredScope) throw new Error("Unsupported job kind.");

  const device = registry.authenticateDevice(request.deviceId, request.deviceToken);
  const workspace = registry.getWorkspace(request.workspaceId);
  if (!workspace || workspace.status !== "active") {
    throw new Error("Workspace is missing or revoked.");
  }
  if (workspace.deviceId !== device.id) {
    throw new Error("Workspace does not belong to the authenticated device.");
  }

  // Registered roots are metadata, not permission to execute arbitrary paths.
  // This dispatcher intentionally supports only the two fixed project roots.
  if (workspace.rootPath !== getWorkspaceRoot(request.workspace)) {
    throw new Error("Registered workspace does not match the permitted project root.");
  }
  if (!registry.authorizeAgent(request.agentId, workspace.id, requiredScope)) {
    throw new Error(`Agent is not authorized for workspace scope: ${requiredScope}.`);
  }
  return { device, workspace, agentId: request.agentId, jobKind: request.jobKind, requiredScope };
}

/** Re-checks revocation and grants immediately before dispatch without storing a device token. */
export function revalidateQueuedDeviceJob(
  registry: DeviceRegistry,
  input: {
    deviceId: string;
    agentId: string;
    workspaceId: string;
    workspace: AgentWorkspace;
    jobKind: JobKind;
  }
): boolean {
  const requiredScope = JOB_SCOPE[input.jobKind];
  if (!requiredScope) return false;
  const device = registry.getDevice(input.deviceId);
  const workspace = registry.getWorkspace(input.workspaceId);
  if (!device || device.status !== "active" ||
      !workspace || workspace.status !== "active" ||
      workspace.deviceId !== device.id) return false;
  try {
    if (workspace.rootPath !== getWorkspaceRoot(input.workspace)) return false;
  } catch {
    return false;
  }
  return registry.authorizeAgent(input.agentId, workspace.id, requiredScope);
}
