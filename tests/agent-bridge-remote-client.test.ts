import { describe, expect, it, vi } from "vitest";
import { RemoteAgentRelayClient } from "../packages/agent-bridge/remote-client.js";

describe("RemoteAgentRelayClient", () => {
  it("uses HTTPS, the publishable key, and the worker bearer token", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ job: null }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };
    const client = new RemoteAgentRelayClient({
      relayUrl: "https://relay.example/",
      apiKey: "sb_publishable_test",
      workerToken: "worker-secret-token-long-enough",
      fetcher
    });

    expect(await client.claim()).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://relay.example/functions/v1/agent-relay/worker/claim");
    expect(new Headers(calls[0].init?.headers).get("apikey"))
      .toBe("sb_publishable_test");
    expect(new Headers(calls[0].init?.headers).get("authorization"))
      .toBe("Bearer worker-secret-token-long-enough");
  });

  it("checks authorization through the hosted worker endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ authorized: true }), { status: 200 });
    };
    const client = new RemoteAgentRelayClient({
      relayUrl: "https://relay.example", apiKey: "public-key",
      workerToken: "worker-secret-token-long-enough", fetcher
    });
    expect(await client.authorize("job-123")).toBe(true);
    expect(calls[0].url).toBe("https://relay.example/functions/v1/agent-relay/worker/authorize");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ job_id: "job-123" });
  });

  it("rejects non-HTTPS relay endpoints", () => {
    expect(() => new RemoteAgentRelayClient({
      relayUrl: "http://relay.example",
      apiKey: "public-key",
      workerToken: "worker-secret-token-long-enough"
    })).toThrow("Remote relay URL must use HTTPS.");
  });

  it("surfaces bounded relay error messages", async () => {
    const fetcher: typeof fetch = async () => new Response(
      JSON.stringify({ error: "Unauthorized." }),
      { status: 401, headers: { "content-type": "application/json" } }
    );
    const client = new RemoteAgentRelayClient({
      relayUrl: "https://relay.example",
      apiKey: "public-key",
      workerToken: "worker-secret-token-long-enough",
      fetcher
    });

    await expect(client.claim()).rejects.toThrow("Unauthorized.");
  });
});
