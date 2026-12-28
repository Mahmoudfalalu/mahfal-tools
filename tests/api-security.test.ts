import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";


const TOKEN = "test-only-mahfal-api-token-123456789";

process.env.NODE_ENV = "test";
process.env.MAHFAL_API_TOKEN = TOKEN;
process.env.MAHFAL_API_CORS_ORIGINS = "https://mahfal.example";

const { app } = await import("../apps/api/src/index.js");
const ALLOWED_ORIGIN = "https://mahfal.example";
const BLOCKED_ORIGIN = "https://untrusted.example";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine test server address");
  }

  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });

  delete process.env.MAHFAL_API_TOKEN;
  delete process.env.MAHFAL_API_CORS_ORIGINS;
});

describe("MAHFAL API security", () => {
  it("keeps health endpoint public", async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
  });

  it("rejects missing bearer token", async () => {
    const response = await fetch(`${baseUrl}/api/tools`);
    expect(response.status).toBe(401);
  });

  it("rejects invalid bearer token", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, {
      headers: { Authorization: "Bearer wrong-token" }
    });
    expect(response.status).toBe(401);
  });

  it("blocks unauthenticated tool execution", async () => {
    const response = await fetch(`${baseUrl}/api/tools/json-cleaner`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ json: "{}" })
    });
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("UNAUTHORIZED");
  });

  it("allows valid bearer token", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, {
      headers: { Authorization: `Bearer ${TOKEN}` }
    });
    expect(response.status).toBe(200);
    expect((await response.json()).tools).toBeDefined();
  });

  it("allows the configured CORS origin", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Origin: ALLOWED_ORIGIN
      }
    });
    expect(response.headers.get("access-control-allow-origin"))
      .toBe(ALLOWED_ORIGIN);
  });

  it("does not allow an unconfigured CORS origin", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Origin: BLOCKED_ORIGIN
      }
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows authenticated API preflight from configured origin", async () => {
    const response = await fetch(`${baseUrl}/api/tools`, {
      method: "OPTIONS",
      headers: {
        Origin: ALLOWED_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type"
      }
    });
    expect(response.headers.get("access-control-allow-origin"))
      .toBe(ALLOWED_ORIGIN);
  });
});
