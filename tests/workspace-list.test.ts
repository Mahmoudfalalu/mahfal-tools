import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { getTool } from "../packages/core/registry.js";
import { runTool } from "../packages/core/runner.js";
import { WORKSPACES } from "../packages/core/workspaces.js";

const tool = getTool("workspace-list");

describe("workspace-list tool", () => {
  it("is registered correctly", () => {
    expect(tool).toBeDefined();
    expect(tool?.manifest.name).toBe("workspace-list");
  });

  it.each(["mahfal-tools", "mahfal-ai"] as const)(
    "lists permitted entries in %s",
    async (workspace) => {
      const result = await runTool(tool!, { workspace });
      const data = result.result as {
        workspace: string;
        entries: Array<{ name: string; type: string }>;
        count: number;
        truncated: boolean;
      };

      expect(data.workspace).toBe(workspace);
      expect(data.entries.length).toBe(data.count);
      expect(data.count).toBeLessThanOrEqual(100);
      expect(typeof data.truncated).toBe("boolean");
      expect(data.entries.length).toBeGreaterThan(0);

      for (const entry of data.entries) {
        expect(entry.name).not.toMatch(/^\./);
        expect(["file", "directory"]).toContain(entry.type);
      }
    }
  );

  it("excludes sensitive and blocked top-level entries", async () => {
    const blocked = new Set([
      ".git", ".env", ".ssh", ".gnupg",
      "node_modules", "__pycache__", "venv",
      ".venv", "secrets", "credentials",
      "backups", "models", "data", "logs"
    ]);

    for (const workspace of ["mahfal-tools", "mahfal-ai"] as const) {
      const result = await runTool(tool!, { workspace });
      const data = result.result as {
        entries: Array<{ name: string }>;
      };

      for (const entry of data.entries) {
        expect(blocked.has(entry.name.toLowerCase())).toBe(false);
      }
    }
  });

  it("excludes symbolic links", async () => {
    for (const workspace of ["mahfal-tools", "mahfal-ai"] as const) {
      const root = WORKSPACES[workspace];

      const symlinks = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isSymbolicLink())
        .map((entry) => entry.name);

      const result = await runTool(tool!, { workspace });
      const data = result.result as {
        entries: Array<{ name: string }>;
      };

      for (const name of symlinks) {
        expect(data.entries.some((entry) => entry.name === name)).toBe(false);
      }
    }
  });

  it("rejects an unapproved workspace", async () => {
    await expect(
      runTool(tool!, { workspace: "etc" })
    ).rejects.toThrow();
  });
});
