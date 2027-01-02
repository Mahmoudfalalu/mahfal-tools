import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AgentRelayConsoleClient } from "../packages/agent-bridge/relay-console.js";

const TOKEN = "test-only-mahfal-console-token-123456789";
const JOB_ID = "6a0f8c42-70f3-4f32-a5a7-34c3a49f13e8";
const APPROVAL_ID = "7b0f8c42-70f3-4f32-a5a7-34c3a49f13e8";

process.env.NODE_ENV = "test";
process.env.MAHFAL_API_TOKEN = TOKEN;

const { createApp } = await import("../apps/api/src/index.js");
const createJob = vi.fn(async (input: Record<string, unknown>) => ({ job: { id: JOB_ID, ...input } }));
const listDevices = vi.fn(async () => ({ devices: [{ id: "device-1", label: "Termux Android" }] }));
const listJobs = vi.fn(async (_limit?: number) => ({ jobs: [{ id: JOB_ID, kind: "diagnose", status: "queued" }] }));
const getJob = vi.fn(async (id: string) => ({ job: { id, status: "queued" }, approvals: [] }));
const decideApproval = vi.fn(async (id: string, decision: "approved" | "rejected") => ({ approval: { id, decision } }));

const relayClient = {
  createJob,
  listDevices,
  listJobs,
  getJob,
  decideApproval
} as unknown as AgentRelayConsoleClient;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp({ createRelayClient: () => relayClient });
  server = await new Promise<Server>((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not determine test server address.");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  delete process.env.MAHFAL_API_TOKEN;
});

function authHeaders() {
  return { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
}

describe("MAHFAL Agent Console API", () => {
  it("requires the API bearer token for relay devices", async () => {
    const response = await fetch(`${baseUrl}/api/agent-relay/devices`);
    expect(response.status).toBe(401);
  });

  it("exchanges the bearer token for an HttpOnly session cookie", async () => {
    const login = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: authHeaders()
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookie = setCookie.split(";")[0];
    expect(cookie).toMatch(/^mahfal_console_session=\d+\.[a-f0-9]{64}$/);

    const session = await fetch(`${baseUrl}/api/session`, {
      headers: { Cookie: cookie }
    });
    expect(session.status).toBe(200);
    expect((await session.json()).authenticated).toBe(true);

    const devices = await fetch(`${baseUrl}/api/agent-relay/devices`, {
      headers: { Cookie: cookie }
    });
    expect(devices.status).toBe(200);

    const logout = await fetch(`${baseUrl}/api/session`, { method: "DELETE" });
    expect(logout.status).toBe(204);
  });

  it("rejects malformed or forged browser session cookies", async () => {
    const response = await fetch(`${baseUrl}/api/session`, {
      headers: { Cookie: "mahfal_console_session=9999999999.not-a-signature" }
    });
    expect(response.status).toBe(401);
  });

  it("lists devices and jobs through the injected relay client", async () => {
    const [devicesResponse, jobsResponse] = await Promise.all([
      fetch(`${baseUrl}/api/agent-relay/devices`, { headers: authHeaders() }),
      fetch(`${baseUrl}/api/agent-relay/jobs?limit=10`, { headers: authHeaders() })
    ]);
    expect(devicesResponse.status).toBe(200);
    expect((await devicesResponse.json()).devices[0].label).toBe("Termux Android");
    expect(jobsResponse.status).toBe(200);
    expect((await jobsResponse.json()).jobs[0].id).toBe(JOB_ID);
  });

  it("returns manifest schemas for the generic tool runner", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, { headers: authHeaders() });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.tools.length).toBeGreaterThan(0);
    expect(data.tools.every((tool: any) => tool.input_schema && tool.output_schema)).toBe(true);
  });

  it("rejects an invalid bearer token when creating a browser session", async () => {
    const response = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { Authorization: "Bearer invalid-token" }
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects traversal before contacting the relay", async () => {
    createJob.mockClear();
    const response = await fetch(`${baseUrl}/api/agent-relay/jobs`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        kind: "inspect",
        workspace: "mahfal-tools",
        payload: { file_path: "../.env" }
      })
    });
    expect(response.status).toBe(400);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("submits a validated job without accepting a caller-supplied agent identity", async () => {
    createJob.mockClear();
    const response = await fetch(`${baseUrl}/api/agent-relay/jobs`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ kind: "diagnose", workspace: "mahfal-tools", payload: {} })
    });
    expect(response.status).toBe(202);
    expect(createJob).toHaveBeenCalledWith({
      kind: "diagnose",
      workspace: "mahfal-tools",
      payload: {}
    });
  });

  it("validates job limits and job identifiers", async () => {
    const limitResponse = await fetch(`${baseUrl}/api/agent-relay/jobs?limit=0`, { headers: authHeaders() });
    const idResponse = await fetch(`${baseUrl}/api/agent-relay/jobs/not-a-uuid`, { headers: authHeaders() });
    expect(limitResponse.status).toBe(400);
    expect(idResponse.status).toBe(400);
  });

  it("retrieves a job and submits an explicit approval decision", async () => {
    const jobResponse = await fetch(`${baseUrl}/api/agent-relay/jobs/${JOB_ID}`, { headers: authHeaders() });
    expect(jobResponse.status).toBe(200);
    const approvalResponse = await fetch(`${baseUrl}/api/agent-relay/approvals/${APPROVAL_ID}/decision`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ decision: "rejected" })
    });
    expect(approvalResponse.status).toBe(200);
    expect(decideApproval).toHaveBeenCalledWith(APPROVAL_ID, "rejected");
  });
});
