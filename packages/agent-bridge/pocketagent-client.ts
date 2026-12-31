export interface CreateRemoteAgentJob {
  kind: "inspect" | "edit" | "test" | "build" | "diagnose";
  workspace: "mahfal-tools" | "mahfal-ai";
  payload: Record<string, unknown>;
  agent_id: string;
  /** Device token from the secure device vault; sent only in a dedicated header. */
  deviceToken: string;
}

export interface PocketAgentRelayClientOptions {
  relayUrl?: string;
  apiKey?: string;
  pocketAgentToken?: string;
  fetcher?: typeof fetch;
}

export class PocketAgentRelayClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;

  constructor(options: PocketAgentRelayClientOptions = {}) {
    const relayUrl = options.relayUrl ?? process.env.MAHFAL_AGENT_RELAY_URL ?? "";
    this.apiKey = options.apiKey ?? process.env.MAHFAL_AGENT_RELAY_API_KEY ?? "";
    this.token = options.pocketAgentToken ??
      process.env.MAHFAL_AGENT_RELAY_POCKETAGENT_TOKEN ?? "";
    this.fetcher = options.fetcher ?? fetch;

    if (!relayUrl || !this.apiKey || !this.token) {
      throw new Error(
        "PocketAgent relay requires MAHFAL_AGENT_RELAY_URL, MAHFAL_AGENT_RELAY_API_KEY, and MAHFAL_AGENT_RELAY_POCKETAGENT_TOKEN."
      );
    }

    const parsed = new URL(relayUrl);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      throw new Error("Remote relay URL must use HTTPS.");
    }
    this.endpoint = `${parsed.toString().replace(/\/+$/, "")}/functions/v1/agent-relay`;
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST",
    body?: object,
    extraHeaders: Record<string, string> = {}
  ): Promise<T> {
    const response = await this.fetcher(`${this.endpoint}${path}`, {
      method,
      headers: {
        apikey: this.apiKey,
        authorization: `Bearer ${this.token}`,
        ...extraHeaders,
        ...(body ? { "content-type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000)
    });

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new Error(`Relay returned an invalid response (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      const message = parsed && typeof parsed === "object" &&
        typeof (parsed as Record<string, unknown>).error === "string"
        ? String((parsed as Record<string, unknown>).error)
        : `Relay request failed (HTTP ${response.status}).`;
      throw new Error(message);
    }
    return parsed as T;
  }

  async createJob(input: CreateRemoteAgentJob) {
    const { deviceToken, ...body } = input;
    if (!deviceToken || deviceToken.length < 32 || deviceToken.length > 256) {
      throw new Error("A valid device token is required for hosted job submission.");
    }
    return this.request<{ job: Record<string, unknown> }>(
      "/jobs", "POST", body, { "x-mahfal-device-token": deviceToken }
    );
  }

  async createPairingRequest(label: string) {
    return this.request<{ pairing_request_id: string; challenge: string; expires_at: string }>(
      "/devices/pairing-requests", "POST", { label }
    );
  }

  async pairDevice(challenge: string) {
    return this.request<{ device: Record<string, unknown>; device_token: string }>(
      "/devices/pair", "POST", { challenge }
    );
  }

  async listDevices() {
    return this.request<{ devices: Record<string, unknown>[] }>("/devices", "GET");
  }

  async registerWorkspace(deviceId: string, workspace: "mahfal-tools" | "mahfal-ai") {
    return this.request<{ workspace: Record<string, unknown> }>(
      `/devices/${encodeURIComponent(deviceId)}/workspaces`, "POST", { workspace }
    );
  }

  async grantAgent(
    deviceId: string,
    workspace: "mahfal-tools" | "mahfal-ai",
    agentId: string,
    scopes: Array<"read" | "diagnose" | "write" | "test" | "build">
  ) {
    return this.request<{ grant: Record<string, unknown> }>(
      `/devices/${encodeURIComponent(deviceId)}/grants`, "POST",
      { workspace, agent_id: agentId, scopes }
    );
  }

  async revokeDevice(deviceId: string) {
    return this.request<{ revoked: boolean }>(
      `/devices/${encodeURIComponent(deviceId)}/revoke`, "POST", {}
    );
  }

  async revokeWorkspace(deviceId: string, workspaceId: string) {
    return this.request<{ revoked: boolean }>(
      `/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(workspaceId)}/revoke`,
      "POST", {}
    );
  }

  async revokeAgentGrant(deviceId: string, grantId: string) {
    return this.request<{ revoked: boolean }>(
      `/devices/${encodeURIComponent(deviceId)}/grants/${encodeURIComponent(grantId)}/revoke`,
      "POST", {}
    );
  }

  async listJobs(limit = 20) {
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 50)) : 20;
    return this.request<{ jobs: Record<string, unknown>[] }>(
      `/jobs?limit=${safeLimit}`, "GET"
    );
  }

  async getJob(jobId: string) {
    return this.request<{
      job: Record<string, unknown>;
      approvals: Record<string, unknown>[];
    }>(`/jobs/${encodeURIComponent(jobId)}`, "GET");
  }

  async decideApproval(approvalId: string, decision: "approved" | "rejected") {
    return this.request<{ approval: Record<string, unknown> }>(
      `/approvals/${encodeURIComponent(approvalId)}/decision`,
      "POST",
      { decision }
    );
  }
}
