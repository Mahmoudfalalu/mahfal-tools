import express from "express";
import cors from "cors";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getTool, listTools } from "../../../packages/core/registry.js";
import { runTool } from "../../../packages/core/runner.js";
import { ToolError } from "../../../packages/core/types.js";
import { DeviceRegistry, type WorkspaceScope } from "../../../packages/agent-bridge/device-registry.js";
import { AgentJobStore, type AgentWorkspace, type JobKind } from "../../../packages/agent-bridge/job-store.js";
import { authorizeDeviceJob } from "../../../packages/agent-bridge/device-authorization.js";
import { createRelayConsoleClient, validateRelayConsoleJob, type AgentRelayConsoleClient } from "../../../packages/agent-bridge/relay-console.js";

export function createApp(options: { createRelayClient?: () => AgentRelayConsoleClient } = {}) {
const app = express();

const allowedOrigins = new Set(
  (process.env.MAHFAL_API_CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  credentials: true,
  maxAge: 600
}));

app.use(express.json({ limit: "1mb" }));

// Public health check; does not expose tools or secrets.
app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "mahfal-tools-api" });
});

const SESSION_COOKIE_NAME = "mahfal_console_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;

function isValidBearerToken(req: express.Request, expected: string): boolean {
  const match = /^Bearer\s+([^\s]+)$/i.exec(req.get("authorization") ?? "");
  const supplied = Buffer.from(match?.[1] ?? "");
  const expectedBuffer = Buffer.from(expected);
  return supplied.length === expectedBuffer.length &&
    timingSafeEqual(supplied, expectedBuffer);
}

function isValidSessionCookie(req: express.Request, secret: string): boolean {
  const cookieHeader = req.get("cookie") ?? "";
  const cookie = cookieHeader.split(";").map(part => part.trim())
    .find(part => part.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!cookie) return false;

  const value = cookie.slice(SESSION_COOKIE_NAME.length + 1);
  const separator = value.indexOf(".");
  if (separator < 1) return false;
  const expiresAt = value.slice(0, separator);
  if (!/^\d{10,13}$/.test(expiresAt)) return false;
  const expiry = Number(expiresAt);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + SESSION_TTL_SECONDS + 60) return false;

  const supplied = Buffer.from(value.slice(separator + 1), "hex");
  const expected = createHmac("sha256", secret)
    .update(`mahfal-console-session:${expiresAt}`)
    .digest();
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function setConsoleSession(req: express.Request, res: express.Response): void {
  const secret = process.env.MAHFAL_API_TOKEN!;
  const expiresAt = String(Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS);
  const signature = createHmac("sha256", secret)
    .update(`mahfal-console-session:${expiresAt}`)
    .digest("hex");
  const secure = req.secure || req.get("x-forwarded-proto") === "https";
  res.cookie(SESSION_COOKIE_NAME, `${expiresAt}.${signature}`, {
    httpOnly: true,
    secure,
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_TTL_SECONDS * 1000
  });
}

// Browser sessions use a signed, HttpOnly cookie. The API bearer token is
// exchanged once and is never persisted in browser JavaScript storage.
function requireApiToken(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const expected = process.env.MAHFAL_API_TOKEN;

  if (!expected || Buffer.byteLength(expected) < 32) {
    return res.status(503).json({
      error: {
        code: "API_AUTH_NOT_CONFIGURED",
        message: "API authentication is not configured."
      }
    });
  }

  if (!isValidBearerToken(req, expected) && !isValidSessionCookie(req, expected)) {
    return res.status(401).json({
      error: {
        code: "UNAUTHORIZED",
        message: "A valid API session is required."
      }
    });
  }

  next();
}

function bridgeError(res: express.Response, error: unknown, status = 400) {
  return res.status(status).json({
    error: {
      code: "AGENT_BRIDGE_REQUEST_REJECTED",
      message: error instanceof Error ? error.message : "Agent Bridge request rejected."
    }
  });
}

const relayClient = () => (options.createRelayClient ?? createRelayConsoleClient)();

// Exchange the bearer token for a short-lived HttpOnly browser session.
app.post("/api/session", (req, res) => {
  const expected = process.env.MAHFAL_API_TOKEN;
  if (!expected || Buffer.byteLength(expected) < 32) {
    return res.status(503).json({ error: { code: "API_AUTH_NOT_CONFIGURED", message: "API authentication is not configured." } });
  }
  if (!isValidBearerToken(req, expected)) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "A valid bearer token is required." } });
  }
  setConsoleSession(req, res);
  return res.json({ authenticated: true, expiresIn: SESSION_TTL_SECONDS });
});

app.get("/api/session", requireApiToken, (_req, res) => {
  res.json({ authenticated: true });
});

app.delete("/api/session", (req, res) => {
  const secure = req.secure || req.get("x-forwarded-proto") === "https";
  res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, secure, sameSite: "strict", path: "/" });
  res.status(204).end();
});

// Hosted Agent Relay console endpoints accept the local API bearer token or
// its signed browser session; relay and device credentials stay on this host.
app.get("/api/agent-relay/devices", requireApiToken, async (_req, res) => {
  try {
    return res.json(await relayClient().listDevices());
  } catch {
    return res.status(503).json({
      error: { code: "AGENT_RELAY_UNAVAILABLE", message: "Hosted Agent Relay is unavailable or not configured on this host." }
    });
  }
});

app.get("/api/agent-relay/jobs", requireApiToken, async (req, res) => {
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined ? 20 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return res.status(400).json({
      error: { code: "INVALID_LIMIT", message: "limit must be an integer from 1 to 50." }
    });
  }
  try {
    return res.json(await relayClient().listJobs(limit));
  } catch {
    return res.status(503).json({
      error: { code: "AGENT_RELAY_UNAVAILABLE", message: "Hosted Agent Relay is unavailable or not configured on this host." }
    });
  }
});

app.get("/api/agent-relay/jobs/:jobId", requireApiToken, async (req, res) => {
  const jobId = req.params.jobId as string;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
    return res.status(400).json({
      error: { code: "INVALID_JOB_ID", message: "A valid job UUID is required." }
    });
  }
  try {
    return res.json(await relayClient().getJob(jobId));
  } catch {
    return res.status(503).json({
      error: { code: "AGENT_RELAY_UNAVAILABLE", message: "Unable to retrieve the hosted job." }
    });
  }
});

app.post("/api/agent-relay/jobs", requireApiToken, async (req, res) => {
  try {
    validateRelayConsoleJob(req.body);
  } catch (error) {
    return bridgeError(res, error, 400);
  }
  try {
    const { kind, workspace, payload } = req.body;
    const result = await relayClient().createJob({ kind, workspace, payload });
    return res.status(202).json(result);
  } catch {
    return res.status(502).json({
      error: { code: "AGENT_RELAY_SUBMISSION_FAILED", message: "The relay rejected or could not accept the job. Check workspace grants and relay connectivity." }
    });
  }
});

app.post("/api/agent-relay/approvals/:approvalId/decision", requireApiToken, async (req, res) => {
  const approvalId = req.params.approvalId as string;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId) ||
      (req.body?.decision !== "approved" && req.body?.decision !== "rejected")) {
    return res.status(400).json({
      error: { code: "INVALID_APPROVAL_DECISION", message: "A valid approval ID and approved/rejected decision are required." }
    });
  }
  try {
    return res.json(await relayClient().decideApproval(approvalId, req.body.decision));
  } catch {
    return res.status(502).json({
      error: { code: "AGENT_RELAY_APPROVAL_FAILED", message: "The relay could not process this approval decision." }
    });
  }
});

// Pairing and management operations are protected by the server API token.
// Device tokens are returned only by the one-time pairing response.
app.post("/api/agent-bridge/pairing-requests", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    const pairing = registry.createPairingRequest({
      deviceName: req.body?.deviceName,
      platform: req.body?.platform
    });
    return res.status(201).json(pairing);
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/pair", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    const paired = registry.pairDevice(req.body?.code);
    return res.status(201).json(paired);
  } catch (error) {
    return bridgeError(res, error, 401);
  } finally {
    registry.close();
  }
});

app.get("/api/agent-bridge/devices", requireApiToken, (_req, res) => {
  const registry = new DeviceRegistry();
  try {
    return res.json({ devices: registry.listDevices() });
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/workspaces", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    const workspace = registry.registerWorkspace({
      deviceId: req.body?.deviceId,
      name: req.body?.name,
      rootPath: req.body?.rootPath
    });
    return res.status(201).json({ workspace });
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/agent-grants", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    const grantId = registry.grantAgentAccess({
      agentId: req.body?.agentId,
      workspaceId: req.body?.workspaceId,
      scopes: req.body?.scopes as WorkspaceScope[]
    });
    return res.status(201).json({ grantId });
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/jobs", requireApiToken, (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !["mahfal-tools", "mahfal-ai"].includes(body.workspace)) {
    return bridgeError(res, new Error("Invalid job request."));
  }
  const registry = new DeviceRegistry();
  const store = new AgentJobStore();
  try {
    const authorization = authorizeDeviceJob(registry, {
      deviceId: body.deviceId,
      deviceToken: body.deviceToken,
      agentId: body.agentId,
      workspaceId: body.workspaceId,
      jobKind: body.kind as JobKind,
      workspace: body.workspace as AgentWorkspace
    });
    const job = store.enqueueJob({
      kind: body.kind as JobKind,
      workspace: body.workspace as AgentWorkspace,
      payload: body.payload,
      deviceId: authorization.device.id,
      agentId: authorization.agentId,
      registryWorkspaceId: authorization.workspace.id
    });
    return res.status(202).json({ job });
  } catch (error) {
    return bridgeError(res, error, 403);
  } finally {
    store.close();
    registry.close();
  }
});

app.post("/api/agent-bridge/devices/:deviceId/revoke", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    return res.json({ device: registry.revokeDevice(req.params.deviceId as string) });
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/workspaces/:workspaceId/revoke", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    return res.json({ workspace: registry.revokeWorkspace(req.params.workspaceId as string) });
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.post("/api/agent-bridge/agent-grants/revoke", requireApiToken, (req, res) => {
  const registry = new DeviceRegistry();
  try {
    registry.revokeAgentAccess(req.body?.agentId, req.body?.workspaceId);
    return res.status(204).end();
  } catch (error) {
    return bridgeError(res, error);
  } finally {
    registry.close();
  }
});

app.get("/api/tools", requireApiToken, (_req, res) => {
  const tools = listTools().map(tool => {
    const definition = getTool(tool.name);
    return {
      ...tool,
      mode: definition?.manifest.mode,
      timeout_ms: definition?.manifest.timeout_ms,
      input_schema: definition?.manifest.input_schema,
      output_schema: definition?.manifest.output_schema
    };
  });
  res.json({ tools });
});

app.post("/api/tools/:name", requireApiToken, async (req, res) => {
  const toolName = Array.isArray(req.params.name)
    ? req.params.name[0]
    : req.params.name;
  const tool = getTool(toolName);

  if (!tool) {
    return res.status(404).json({
      error: {
        code: "TOOL_NOT_FOUND",
        message: "Unknown tool."
      }
    });
  }

  try {
    return res.json(await runTool(tool, req.body));
  } catch (error) {
    const e =
      error instanceof ToolError
        ? error
        : new ToolError(
            "INTERNAL_ERROR",
            "Unexpected server error.",
            500
          );

    return res.status(e.statusCode).json({
      error: {
        code: e.code,
        message: e.message,
        details: e.details
      }
    });
  }
});

// Default to loopback. Configure HOST=0.0.0.0 only for
// an intentionally exposed, authenticated deployment.
if (process.env.NODE_ENV !== "test") {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";

  app.listen(port, host, () => {
    console.log(`MAHFAL Tools API listening on http://${host}:${port}`);
  });
}

return app;
}

export const app = createApp();
