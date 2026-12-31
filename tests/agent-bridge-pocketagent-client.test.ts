import { describe, expect, it } from "vitest";
import { PocketAgentRelayClient } from "../packages/agent-bridge/pocketagent-client.js";

describe("PocketAgentRelayClient", () => {
  it("creates a job using its separate PocketAgent bearer credential", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(JSON.stringify({ job: { id: "job-1", status: "queued" } }), {
        status: 201,
        headers: { "content-type": "application/json" }
      });
    };
    const client = new PocketAgentRelayClient({
      relayUrl: "https://relay.example",
      apiKey: "sb_publishable_test",
      pocketAgentToken: "pocketagent-secret-token",
      fetcher
    });

    const result = await client.createJob({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: {},
      device_id: "device-1",
      agent_id: "agent-1",
      registry_workspace_id: "workspace-1"
    });

    expect(result.job.id).toBe("job-1");
    expect(requestUrl).toBe("https://relay.example/functions/v1/agent-relay/jobs");
    expect(new Headers(requestInit?.headers).get("authorization"))
      .toBe("Bearer pocketagent-secret-token");
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      kind: "diagnose", workspace: "mahfal-tools", payload: {},
      device_id: "device-1", agent_id: "agent-1", registry_workspace_id: "workspace-1"
    });
  });

  it("bounds job listing requests", async () => {
    let requestUrl = "";
    const fetcher: typeof fetch = async input => {
      requestUrl = String(input);
      return new Response(JSON.stringify({ jobs: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };
    const client = new PocketAgentRelayClient({
      relayUrl: "https://relay.example",
      apiKey: "public-key",
      pocketAgentToken: "pocketagent-secret-token",
      fetcher
    });

    await client.listJobs(5000);
    expect(requestUrl.endsWith("/jobs?limit=50")).toBe(true);
  });
});
