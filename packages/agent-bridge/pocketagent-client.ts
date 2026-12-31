export interface CreateRemoteAgentJob {
  kind: "inspect" | "edit" | "test" | "build" | "diagnose";
  workspace: "mahfal-tools" | "mahfal-ai";
  payload: Record<string, unknown>;
  device_id: string;
  agent_id: string;
  registry_workspace_id: string;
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
    body?: object
  ): Promise<T> {
    const response = await this.fetcher(`${this.endpoint}${path}`, {
      method,
      headers: {
        apikey: this.apiKey,
        authorization: `Bearer ${this.token}`,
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
    return this.request<{ job: Record<string, unknown> }>("/jobs", "POST", input);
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
