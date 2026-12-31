export interface RemoteRelayJob {
  id: string;
  kind: "inspect" | "edit" | "test" | "build" | "diagnose";
  workspace: "mahfal-tools" | "mahfal-ai";
  payload: Record<string, unknown>;
  status: "running";
  created_at: string;
  updated_at: string;
  lease_until: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  /** Required ownership metadata; revalidated against the hosted authorization registry. */
  device_id: string;
  agent_id: string;
  registry_workspace_id: string;
  attempts: number;
}

export interface RemoteAgentRelayClientOptions {
  relayUrl?: string;
  apiKey?: string;
  workerToken?: string;
  fetcher?: typeof fetch;
}

export class RemoteAgentRelayClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly workerToken: string;
  private readonly fetcher: typeof fetch;

  constructor(options: RemoteAgentRelayClientOptions = {}) {
    const relayUrl = options.relayUrl ?? process.env.MAHFAL_AGENT_RELAY_URL ?? "";
    this.apiKey = options.apiKey ?? process.env.MAHFAL_AGENT_RELAY_API_KEY ?? "";
    this.workerToken = options.workerToken ?? process.env.MAHFAL_AGENT_RELAY_WORKER_TOKEN ?? "";
    this.fetcher = options.fetcher ?? fetch;

    if (!relayUrl || !this.apiKey || !this.workerToken) {
      throw new Error(
        "Remote relay requires MAHFAL_AGENT_RELAY_URL, MAHFAL_AGENT_RELAY_API_KEY, and MAHFAL_AGENT_RELAY_WORKER_TOKEN."
      );
    }

    const parsed = new URL(relayUrl);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      throw new Error("Remote relay URL must use HTTPS.");
    }
    this.endpoint = `${parsed.toString().replace(/\/+$/, "")}/functions/v1/agent-relay`;
  }

  private async post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    const response = await this.fetcher(`${this.endpoint}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: this.apiKey,
        authorization: `Bearer ${this.workerToken}`
      },
      body: JSON.stringify(body),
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

  async claim(): Promise<RemoteRelayJob | null> {
    const result = await this.post<{ job: RemoteRelayJob | null }>("/worker/claim");
    return result.job ?? null;
  }

  async authorize(jobId: string): Promise<boolean> {
    const result = await this.post<{ authorized: boolean }>("/worker/authorize", { job_id: jobId });
    return result.authorized === true;
  }

  async heartbeat(jobId: string): Promise<void> {
    await this.post("/worker/heartbeat", { job_id: jobId });
  }

  async complete(jobId: string, result: Record<string, unknown>): Promise<void> {
    await this.post("/worker/complete", { job_id: jobId, result });
  }

  async fail(
    jobId: string,
    error: string,
    result: Record<string, unknown> = {}
  ): Promise<void> {
    await this.post("/worker/fail", { job_id: jobId, error, result });
  }

  async requestApproval(
    jobId: string,
    action: string,
    details: Record<string, unknown>
  ): Promise<unknown> {
    return this.post("/worker/approval", {
      job_id: jobId,
      action,
      details
    });
  }
}
