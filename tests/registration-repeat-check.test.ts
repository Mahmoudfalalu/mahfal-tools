import { describe, expect, it } from "vitest";
import { getTool } from "../packages/core/registry.js";
import { runTool } from "../packages/core/runner.js";

const tool = getTool("registration-repeat-check");

describe("registration-repeat-check tool", () => {
  it("is registered correctly", () => {
    expect(tool).toBeDefined();
    expect(tool?.manifest.name).toBe("registration-repeat-check");
  });

  it("detects repeated tool names and reports occurrence counts", async () => {
    const result = await runTool(tool!, {
      names: [
        "json-cleaner",
        "dns-lookup",
        "json-cleaner",
        "git-status",
        "dns-lookup",
        "json-cleaner"
      ]
    });

    expect(result.result).toEqual({
      total_names: 6,
      unique_names: 3,
      duplicate_count: 2,
      has_duplicates: true,
      duplicate_names: [
        { name: "dns-lookup", occurrences: 2 },
        { name: "json-cleaner", occurrences: 3 }
      ]
    });
  });

  it("reports no duplicates for unique names", async () => {
    const result = await runTool(tool!, {
      names: ["json-cleaner", "dns-lookup", "git-status"]
    });

    expect(result.result).toEqual({
      total_names: 3,
      unique_names: 3,
      duplicate_count: 0,
      has_duplicates: false,
      duplicate_names: []
    });
  });

  it("handles an empty list", async () => {
    const result = await runTool(tool!, { names: [] });

    expect(result.result).toMatchObject({
      total_names: 0,
      unique_names: 0,
      duplicate_count: 0,
      has_duplicates: false,
      duplicate_names: []
    });
  });

  it("rejects invalid tool names", async () => {
    await expect(
      runTool(tool!, { names: ["json-cleaner", "../etc/passwd"] })
    ).rejects.toThrow();
  });

  it("rejects more than 500 names", async () => {
    await expect(
      runTool(tool!, { names: Array(501).fill("json-cleaner") })
    ).rejects.toThrow();
  });
});
