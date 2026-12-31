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

  it("locks active ownership and grant rows while validating authorization", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261231121500_authorized_relay_job_heartbeat.sql"),
      "utf8"
    );
    expect(migration).toMatch(/for share of d, c, w, g/i);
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
