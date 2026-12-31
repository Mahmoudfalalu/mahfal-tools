import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("hosted Agent Relay CORS contract", () => {
  it("allows the device-token header used when submitting hosted jobs", () => {
    const source = readFileSync(
      join(process.cwd(), "supabase/functions/agent-relay/index.ts"),
      "utf8"
    );
    expect(source).toMatch(/"access-control-allow-headers":\s*"[^"]*x-mahfal-device-token[^"]*"/);
  });
});
