import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("hosted Agent Relay authorization heartbeat contract", () => {
  it("uses the transactional authorization-and-heartbeat RPC", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain('db.rpc("authorized_heartbeat_relay_job"');
    expect(source).not.toContain('db.rpc("heartbeat_relay_job"');
  });


  it("rejects SQL NULL as well as non-object completion results", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231133000_authorized_relay_job_completion.sql"),
      "utf8"
    );
    expect(migration).toMatch(/if p_result is null or jsonb_typeof\(p_result\) <> 'object' then/i);
  });

  it("fails closed when the publishable API key is not configured", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain("API_KEYS.size === 0");
    expect(source).toContain("if (!API_KEYS.has(req.headers.get(\"apikey\") ?? \"\"))");
  });

  it("locks active ownership and grant rows while validating authorization", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231121500_authorized_relay_job_heartbeat.sql"),
      "utf8"
    );
    expect(migration).toMatch(/from public\.relay_devices d[\s\S]*?for share;[\s\S]*?from public\.relay_credentials c[\s\S]*?for share;[\s\S]*?from public\.relay_device_workspaces w[\s\S]*?for share;[\s\S]*?from public\.relay_agent_grants g[\s\S]*?for share;/i);
    expect(migration).toContain("public.validate_relay_job_authorization(p_job_id, p_worker_id)");
    expect(migration).toContain("public.heartbeat_relay_job(");
    expect(migration).toContain("public.finish_relay_job(");
  });

  it("requires authorization-aware finalization for successful completion", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain('db.rpc("authorized_complete_relay_job"');
    expect(source).toContain('db.rpc("finish_relay_job"');
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231133000_authorized_relay_job_completion.sql"),
      "utf8"
    );
    expect(migration).toContain("public.validate_relay_job_authorization(p_job_id, p_worker_id)");
    expect(migration).toContain("public.finish_relay_job(p_job_id, p_worker_id, p_result, null)");
    expect(migration).toContain("authorization_revoked");
  });
});

describe("hosted device lifecycle transaction contract", () => {
  it("uses an atomic pairing RPC rather than consuming the challenge before insertion", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain('db.rpc("pair_relay_device"');
    expect(source).not.toMatch(/from\("relay_pairing_requests"\)[\s\S]{0,400}update\(\{ consumed_at:/);
  });

  it("serializes workspace registration and revocation through database RPCs", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain('db.rpc("register_relay_device_workspace"');
    expect(source).toContain('db.rpc("revoke_relay_device_workspace"');
    expect(source).not.toContain('update({ revoked_at: new Date().toISOString() })\n        .eq("device_workspace_id"');
  });

  it("defines service-role-only lifecycle RPCs with a fixed lock order", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231121500_authorized_relay_job_heartbeat.sql"),
      "utf8"
    );
    for (const fn of [
      "pair_relay_device",
      "register_relay_device_workspace",
      "revoke_relay_device_workspace"
    ]) {
      expect(migration).toContain(`function public.${fn}(`);
      expect(migration).toContain(`grant execute on function public.${fn}`);
    }
    expect(migration).toContain("device, credential, workspace, then grant locks");
  });
});


describe("hosted agent grant lifecycle transaction contract", () => {
  it("uses transactional RPCs for grant creation and revocation", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toContain('db.rpc("grant_relay_agent_access"');
    expect(source).toContain('db.rpc("revoke_relay_agent_access"');
    expect(source).not.toContain('.from("relay_agent_grants").upsert(');
    expect(source).not.toContain('.from("relay_agent_grants").update(');
  });


  it("rate limits every authenticated device-management endpoint", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    const routes = [
      'if (req.method === "GET" && parts.length === 1 && parts[0] === "devices")',
      'if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "workspaces")',
      'if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "grants")',
      'if (req.method === "POST" && parts.length === 5 && parts[0] === "devices" && parts[2] === "workspaces" && parts[4] === "revoke")',
      'if (req.method === "POST" && parts.length === 5 && parts[0] === "devices" && parts[2] === "grants" && parts[4] === "revoke")',
      'if (req.method === "POST" && parts.length === 3 && parts[0] === "devices" && parts[2] === "revoke")'
    ];
    for (const route of routes) {
      const start = source.indexOf(route);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = source.indexOf("\\n    if (req.method", start + route.length);
      const block = source.slice(start, next < 0 ? source.length : next);
      expect(block).toContain("if (!checkRate(actor))");
    }
  });

  it("serializes grant lifecycle operations using the established lock order", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231150000_transactional_agent_grant_lifecycle.sql"),
      "utf8"
    );
    for (const fn of ["grant_relay_agent_access", "revoke_relay_agent_access"]) {
      expect(migration).toContain(`function public.${fn}(`);
      expect(migration).toContain(`grant execute on function public.${fn}`);
    }
    expect(migration).toMatch(/relay_devices d[\s\S]*?for update;[\s\S]*?relay_credentials c[\s\S]*?for share;[\s\S]*?relay_device_workspaces w[\s\S]*?for update;/i);
    expect(migration).toContain("from public, anon, authenticated");
  });
});
