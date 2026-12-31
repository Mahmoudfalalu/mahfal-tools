import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
let SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
if (!SERVICE_KEY) {
  try {
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    SERVICE_KEY = typeof secretKeys.default === "string"
      ? secretKeys.default
      : String(Object.values(secretKeys)[0] ?? "");
  } catch {
    SERVICE_KEY = "";
  }
}
const API_KEYS = new Set<string>();
for (const key of [Deno.env.get("SUPABASE_ANON_KEY")]) {
  if (key) API_KEYS.add(key);
}
try {
  const publishableKeys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
  for (const key of Object.values(publishableKeys)) {
    if (typeof key === "string") API_KEYS.add(key);
  }
} catch {
  // Legacy anon key remains supported when the new key map is unavailable.
}

if (!SUPABASE_URL || !SERVICE_KEY) {
  throw new Error("Relay database environment is not configured.");
}

const db = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, apikey, content-type, x-mahfal-device-token"
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers });
}

function objectBody(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((part) => part.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((part) => part.toString(16).padStart(2, "0")).join("");
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > 72 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return objectBody(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function authenticate(req: Request, expectedRole?: "pocketagent" | "worker") {
  const match = /^Bearer\s+([^\s]+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!match || match[1].length < 32 || match[1].length > 256) return null;
  const hash = await sha256(match[1]);
  const { data, error } = await db
    .from("relay_credentials")
    .select("id, role")
    .eq("token_hash", hash)
    .is("revoked_at", null)
    .maybeSingle();
  if (error || !data || (expectedRole && data.role !== expectedRole)) return null;
  await db.from("relay_credentials").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return { id: data.id as string, role: data.role as "pocketagent" | "worker" };
}

async function audit(
  actor: { id: string; role: "pocketagent" | "worker" },
  event: string,
  jobId: string | null,
  details: Record<string, unknown> = {}
) {
  await db.from("relay_audit").insert({
    job_id: jobId,
    actor_role: actor.role,
    actor_credential_id: actor.id,
    event,
    details
  });
}

const rateBuckets = new Map<string, { minute: number; count: number }>();

function checkRate(actor: { id: string; role: "pocketagent" | "worker" }): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  const current = rateBuckets.get(actor.id);
  if (!current || current.minute !== minute) {
    rateBuckets.set(actor.id, { minute, count: 1 });
    if (rateBuckets.size > 500) {
      for (const [key, bucket] of rateBuckets) {
        if (bucket.minute < minute - 1) rateBuckets.delete(key);
      }
    }
    return true;
  }
  current.count += 1;
  return current.count <= (actor.role === "worker" ? 180 : 60);
}

function routeParts(url: URL) {
  const path = url.pathname
    .replace(/^\/functions\/v1\/agent-relay(?=\/|$)/, "")
    .replace(/^\/agent-relay(?=\/|$)/, "");
  return path.split("/").filter(Boolean);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const url = new URL(req.url);
  const parts = routeParts(url);

  if (req.method === "GET" && parts.length === 1 && parts[0] === "health") {
    return reply(200, { status: "ok", service: "mahfal-agent-relay" });
  }

  // Supabase's publishable key is an application identifier, not the relay credential.
  // The separate bearer token below is the actual PocketAgent/worker authorization.
  if (API_KEYS.size > 0 && !API_KEYS.has(req.headers.get("apikey") ?? "")) {
    return reply(401, { error: "A valid Supabase publishable API key is required." });
  }

  try {
    if (req.method === "POST" && parts.length === 2 && parts[0] === "devices" && parts[1] === "pairing-requests") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      const label = typeof body?.label === "string" ? body.label.trim() : "";
      if (!label || label.length > 80) return reply(400, { error: "A device label between 1 and 80 characters is required." });
      const challenge = randomSecret();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      const { data, error } = await db.from("relay_pairing_requests").insert({
        owner_credential_id: actor.id, challenge_hash: await sha256(challenge),
        label, expires_at: expiresAt
      }).select("id,expires_at").single();
      if (error || !data) return reply(500, { error: "Could not create pairing request." });
      await audit(actor, "device_pairing_requested", null, { pairing_request_id: data.id });
      return reply(201, { pairing_request_id: data.id, challenge, expires_at: data.expires_at });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "devices" && parts[1] === "pair") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body || typeof body.challenge !== "string" || body.challenge.length !== 64) {
        return reply(400, { error: "A valid pairing challenge is required." });
      }
      const challengeHash = await sha256(body.challenge);
      const now = new Date().toISOString();
      const { data: pairing, error: pairingError } = await db.from("relay_pairing_requests")
        .update({ consumed_at: now })
        .eq("owner_credential_id", actor.id).eq("challenge_hash", challengeHash)
        .is("consumed_at", null).gt("expires_at", now)
        .select("id,label").maybeSingle();
      if (pairingError || !pairing) return reply(409, { error: "Pairing challenge is invalid, expired, or already used." });
      const deviceToken = randomSecret();
      const { data: device, error } = await db.from("relay_devices").insert({
        owner_credential_id: actor.id, label: pairing.label, token_hash: await sha256(deviceToken)
      }).select("id,label,created_at").single();
      if (error || !device) return reply(500, { error: "Could not register device." });
      await audit(actor, "device_paired", null, { device_id: device.id });
      return reply(201, { device, device_token: deviceToken });
    }

    if (req.method === "GET" && parts.length === 1 && parts[0] === "devices") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const { data, error } = await db.from("relay_devices")
        .select("id,label,created_at,last_used_at,revoked_at")
        .eq("owner_credential_id", actor.id).order("created_at", { ascending: false });
      if (error) return reply(500, { error: "Could not list devices." });
      return reply(200, { devices: data ?? [] });
    }

    if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "workspaces") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const body = await readJson(req);
      if (!body || !["mahfal-tools", "mahfal-ai"].includes(String(body.workspace))) {
        return reply(400, { error: "A supported workspace is required." });
      }
      const { data: device } = await db.from("relay_devices").select("id")
        .eq("id", parts[1]).eq("owner_credential_id", actor.id).is("revoked_at", null).maybeSingle();
      if (!device) return reply(404, { error: "Active device not found." });
      const { data: previousWorkspace, error: previousError } = await db.from("relay_device_workspaces")
        .select("id,revoked_at").eq("device_id", device.id).eq("workspace", body.workspace).maybeSingle();
      if (previousError) return reply(500, { error: "Could not inspect workspace registration." });
      if (previousWorkspace?.revoked_at) {
        const { error: grantResetError } = await db.from("relay_agent_grants")
          .update({ revoked_at: new Date().toISOString() })
          .eq("device_workspace_id", previousWorkspace.id).is("revoked_at", null);
        if (grantResetError) return reply(500, { error: "Could not reset grants before workspace reactivation." });
      }
      const { data, error } = await db.from("relay_device_workspaces").upsert({
        device_id: device.id, workspace: body.workspace, revoked_at: null
      }, { onConflict: "device_id,workspace" }).select("id,device_id,workspace,created_at").single();
      if (error || !data) return reply(500, { error: "Could not register workspace." });
      await audit(actor, "device_workspace_registered", null, { device_id: device.id, workspace: body.workspace });
      return reply(200, { workspace: data });
    }

    if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "grants") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const body = await readJson(req);
      const scopes = body?.scopes;
      const allowedScopes = ["read", "diagnose", "write", "test", "build"];
      if (!body || typeof body.workspace !== "string" ||
          typeof body.agent_id !== "string" || !body.agent_id.trim() || body.agent_id.length > 128 ||
          !Array.isArray(scopes) || scopes.length < 1 || scopes.length > 5 ||
          scopes.some((scope) => typeof scope !== "string" || !allowedScopes.includes(scope)) ||
          new Set(scopes).size !== scopes.length) {
        return reply(400, { error: "Workspace, agent_id, and unique supported scopes are required." });
      }
      const { data: device } = await db.from("relay_devices").select("id")
        .eq("id", parts[1]).eq("owner_credential_id", actor.id).is("revoked_at", null).maybeSingle();
      if (!device) return reply(404, { error: "Active device not found." });
      const { data: workspace } = await db.from("relay_device_workspaces").select("id")
        .eq("device_id", device.id).eq("workspace", body.workspace).is("revoked_at", null).maybeSingle();
      if (!workspace) return reply(404, { error: "Active registered workspace not found." });
      const { data, error } = await db.from("relay_agent_grants").upsert({
        device_workspace_id: workspace.id, agent_id: body.agent_id.trim(), scopes, revoked_at: null
      }, { onConflict: "device_workspace_id,agent_id" }).select("id,device_workspace_id,agent_id,scopes,created_at").single();
      if (error || !data) return reply(500, { error: "Could not grant agent access." });
      await audit(actor, "agent_grant_updated", null, { device_id: device.id, agent_id: body.agent_id.trim(), workspace: body.workspace, scopes });
      return reply(200, { grant: data });
    }

    if (req.method === "POST" && parts.length === 5 && parts[0] === "devices" && parts[2] === "workspaces" && parts[4] === "revoke") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const { data: device } = await db.from("relay_devices").select("id")
        .eq("id", parts[1]).eq("owner_credential_id", actor.id).maybeSingle();
      if (!device) return reply(404, { error: "Device not found." });
      const { data: workspace } = await db.from("relay_device_workspaces")
        .select("id").eq("id", parts[3]).eq("device_id", device.id).is("revoked_at", null).maybeSingle();
      if (!workspace) return reply(404, { error: "Active workspace not found." });
      const { error: grantError } = await db.from("relay_agent_grants")
        .update({ revoked_at: new Date().toISOString() })
        .eq("device_workspace_id", workspace.id).is("revoked_at", null);
      if (grantError) return reply(500, { error: "Could not revoke workspace grants." });
      const { data, error } = await db.from("relay_device_workspaces")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", workspace.id).eq("device_id", device.id).is("revoked_at", null)
        .select("id").maybeSingle();
      if (error) return reply(500, { error: "Could not revoke workspace." });
      if (!data) return reply(409, { error: "Workspace state changed; retry the operation." });
      await audit(actor, "device_workspace_revoked", null, { device_id: device.id, workspace_id: data.id });
      return reply(200, { revoked: true });
    }

    if (req.method === "POST" && parts.length === 5 && parts[0] === "devices" && parts[2] === "grants" && parts[4] === "revoke") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const { data: device } = await db.from("relay_devices").select("id")
        .eq("id", parts[1]).eq("owner_credential_id", actor.id).maybeSingle();
      if (!device) return reply(404, { error: "Device not found." });
      const { data: workspaces } = await db.from("relay_device_workspaces").select("id").eq("device_id", device.id);
      const workspaceIds = (workspaces ?? []).map((item) => item.id);
      if (workspaceIds.length === 0) return reply(404, { error: "Device grant not found." });
      const { data, error } = await db.from("relay_agent_grants").update({ revoked_at: new Date().toISOString() })
        .eq("id", parts[3]).in("device_workspace_id", workspaceIds).is("revoked_at", null)
        .select("id").maybeSingle();
      if (error) return reply(500, { error: "Could not revoke agent grant." });
      if (!data) return reply(404, { error: "Active agent grant not found." });
      await audit(actor, "agent_grant_revoked", null, { device_id: device.id, grant_id: data.id });
      return reply(200, { revoked: true });
    }

    if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "revoke") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      const { data, error } = await db.from("relay_devices").update({ revoked_at: new Date().toISOString() })
        .eq("id", parts[1]).eq("owner_credential_id", actor.id).is("revoked_at", null)
        .select("id").maybeSingle();
      if (error) return reply(500, { error: "Could not revoke device." });
      if (!data) return reply(404, { error: "Active device not found." });
      await audit(actor, "device_revoked", null, { device_id: data.id });
      return reply(200, { revoked: true });
    }

    if (req.method === "POST" && parts.length === 1 && parts[0] === "jobs") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body) return reply(400, { error: "A JSON object under 72 KiB is required." });
      const { kind, workspace, payload } = body;
      const kinds = ["inspect", "edit", "test", "build", "diagnose"];
      const workspaces = ["mahfal-tools", "mahfal-ai"];
      if (!kinds.includes(String(kind)) || !workspaces.includes(String(workspace)) || !objectBody(payload)) {
        return reply(400, { error: "Unsupported job kind, workspace, or payload." });
      }
      if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 64 * 1024) {
        return reply(413, { error: "Job payload exceeds 64 KiB." });
      }
      const deviceToken = req.headers.get("x-mahfal-device-token") ?? "";
      const agentId = typeof body.agent_id === "string" ? body.agent_id.trim() : "";
      if (!deviceToken || deviceToken.length < 32 || deviceToken.length > 256 ||
          !agentId || agentId.length > 128) {
        return reply(400, { error: "A device token and agent_id are required for hosted jobs." });
      }
      const { data: ownership, error: authorizationError } = await db.rpc("authorize_relay_device_job", {
        p_owner_credential_id: actor.id,
        p_device_token_hash: await sha256(deviceToken),
        p_agent_id: agentId,
        p_workspace: String(workspace),
        p_kind: String(kind)
      });
      if (authorizationError || !ownership?.length) return reply(403, { error: "Device or agent authorization denied." });
      const owner = ownership[0];
      const { data, error } = await db.from("relay_jobs").insert({
        kind, workspace, payload, created_by: actor.id,
        device_id: owner.device_id, agent_id: owner.agent_id,
        registry_workspace_id: owner.registry_workspace_id
      }).select("id,kind,workspace,status,created_at,updated_at,device_id,agent_id,registry_workspace_id").single();
      if (error || !data) return reply(500, { error: "Could not enqueue the job." });
      await audit(actor, "job_queued", data.id, { kind, workspace });
      return reply(201, { job: data });
    }

    if (req.method === "GET" && parts.length === 1 && parts[0] === "jobs") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const requested = Number(url.searchParams.get("limit") ?? "20");
      const limit = Number.isInteger(requested) ? Math.max(1, Math.min(requested, 50)) : 20;
      const { data, error } = await db.from("relay_jobs")
        .select("id,kind,workspace,status,created_at,updated_at,lease_until,error,result,device_id,agent_id,registry_workspace_id")
        .eq("created_by", actor.id).order("created_at", { ascending: false }).limit(limit);
      if (error) return reply(500, { error: "Could not list jobs." });
      return reply(200, { jobs: data ?? [] });
    }

    if (req.method === "GET" && parts.length === 2 && parts[0] === "jobs") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const { data, error } = await db.from("relay_jobs")
        .select("id,kind,workspace,status,created_at,updated_at,lease_until,error,result")
        .eq("id", parts[1]).eq("created_by", actor.id).maybeSingle();
      if (error) return reply(500, { error: "Could not read job." });
      if (!data) return reply(404, { error: "Job not found." });
      const { data: approvals } = await db.from("relay_approvals")
        .select("id,action,details,status,requested_at,decided_at,actor")
        .eq("job_id", data.id).order("requested_at", { ascending: true });
      return reply(200, { job: data, approvals: approvals ?? [] });
    }

    if (req.method === "POST" && parts.length === 3 && parts[0] === "approvals" && parts[2] === "decision") {
      const actor = await authenticate(req, "pocketagent");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body || !["approved", "rejected"].includes(String(body.decision))) {
        return reply(400, { error: "Decision must be approved or rejected." });
      }
      const { data: approval } = await db.from("relay_approvals").select("id,job_id")
        .eq("id", parts[1]).maybeSingle();
      if (!approval) return reply(404, { error: "Approval not found." });
      const { data: job } = await db.from("relay_jobs").select("id,created_by")
        .eq("id", approval.job_id).eq("created_by", actor.id).maybeSingle();
      if (!job) return reply(404, { error: "Approval not found." });
      const { data, error } = await db.rpc("decide_relay_approval", {
        p_approval_id: parts[1],
        p_decision: body.decision,
        p_actor: "pocketagent"
      });
      if (error || !data?.length) return reply(409, { error: "Approval could not be decided." });
      await audit(actor, "approval_decided", job.id, { approval_id: parts[1], decision: body.decision });
      return reply(200, { approval: data[0] });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "worker" && parts[1] === "claim") {
      const actor = await authenticate(req, "worker");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const { data, error } = await db.rpc("claim_relay_job", {
        p_worker_id: actor.id, p_lease_seconds: 60
      });
      if (error) return reply(500, { error: "Could not claim a job." });
      let job = data?.[0] ?? null;
      if (job?.device_id) {
        const { data: authorized, error: authError } = await db.rpc("validate_relay_job_authorization", { p_job_id: job.id, p_worker_id: actor.id });
        if (authError || authorized !== true) {
          await db.rpc("finish_relay_job", {
            p_job_id: job.id, p_worker_id: actor.id, p_result: {},
            p_error: "Device or agent authorization was revoked before dispatch."
          });
          await audit(actor, "job_rejected_authorization", job.id, {});
          job = null;
        }
      }
      if (job) await audit(actor, "job_claimed", job.id, { attempt: job.attempts });
      return reply(200, { job });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "worker" && parts[1] === "authorize") {
      const actor = await authenticate(req, "worker");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body || typeof body.job_id !== "string") return reply(400, { error: "job_id is required." });
      const { data, error } = await db.rpc("validate_relay_job_authorization", {
        p_job_id: body.job_id, p_worker_id: actor.id
      });
      if (error) return reply(500, { error: "Could not validate job authorization." });
      return reply(200, { authorized: data === true });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "worker" && parts[1] === "heartbeat") {
      const actor = await authenticate(req, "worker");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body || typeof body.job_id !== "string") return reply(400, { error: "job_id is required." });
      // A heartbeat is also an authorization checkpoint. Do not extend a
      // hosted job's lease after its device, owner credential, workspace, or
      // agent grant has been revoked.
      const { data: authorized, error: authError } = await db.rpc("validate_relay_job_authorization", {
        p_job_id: body.job_id, p_worker_id: actor.id
      });
      if (authError) return reply(500, { error: "Could not validate job authorization." });
      if (authorized !== true) {
        await db.rpc("finish_relay_job", {
          p_job_id: body.job_id,
          p_worker_id: actor.id,
          p_result: { authorization_revoked: true },
          p_error: "Device or agent authorization was revoked during execution."
        });
        await audit(actor, "job_stopped_authorization", body.job_id, {});
        return reply(409, { error: "Job authorization was revoked." });
      }
      const { data, error } = await db.rpc("heartbeat_relay_job", {
        p_job_id: body.job_id, p_worker_id: actor.id, p_lease_seconds: 60
      });
      if (error || !data?.length) return reply(409, { error: "Job lease was lost." });
      return reply(200, { lease_until: data[0].lease_until });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "worker" && (parts[1] === "complete" || parts[1] === "fail")) {
      const actor = await authenticate(req, "worker");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      if (!body || typeof body.job_id !== "string") return reply(400, { error: "job_id is required." });
      const result = body.result === undefined ? {} : body.result;
      if (!objectBody(result) || new TextEncoder().encode(JSON.stringify(result)).byteLength > 64 * 1024) {
        return reply(413, { error: "Result must be an object under 64 KiB." });
      }
      const failure = parts[1] === "fail";
      if (failure && (typeof body.error !== "string" || !body.error.trim())) {
        return reply(400, { error: "A failure message is required." });
      }
      const { data, error } = await db.rpc("finish_relay_job", {
        p_job_id: body.job_id,
        p_worker_id: actor.id,
        p_result: result,
        p_error: failure ? String(body.error).slice(0, 1000) : null
      });
      if (error || !data?.length) return reply(409, { error: "Job lease was lost or job could not be finalized." });
      await audit(actor, failure ? "job_failed" : "job_completed", body.job_id);
      return reply(200, { job: data[0] });
    }

    if (req.method === "POST" && parts.length === 2 && parts[0] === "worker" && parts[1] === "approval") {
      const actor = await authenticate(req, "worker");
      if (!actor) return reply(401, { error: "Unauthorized." });
      if (!checkRate(actor)) return reply(429, { error: "Rate limit exceeded; retry later." });
      const body = await readJson(req);
      const actions = ["git_push", "git_merge", "deploy", "delete", "secret_change", "outside_workspace"];
      if (!body || typeof body.job_id !== "string" || !actions.includes(String(body.action)) || !objectBody(body.details)) {
        return reply(400, { error: "job_id, supported action, and details object are required." });
      }
      if (new TextEncoder().encode(JSON.stringify(body.details)).byteLength > 8 * 1024) {
        return reply(413, { error: "Approval details exceed 8 KiB." });
      }
      const { data, error } = await db.rpc("request_relay_approval", {
        p_job_id: body.job_id, p_worker_id: actor.id, p_action: body.action, p_details: body.details
      });
      if (error || !data?.length) return reply(409, { error: "Approval request could not be created." });
      await audit(actor, "approval_requested", body.job_id, { approval_id: data[0].id, action: body.action });
      return reply(201, { approval: data[0] });
    }

    return reply(404, { error: "Route not found." });
  } catch {
    return reply(500, { error: "Unexpected relay error." });
  }
});
