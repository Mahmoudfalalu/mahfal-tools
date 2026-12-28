import { describe, expect, it } from "vitest";
import { getTool, listTools } from "../packages/core/registry.js";

describe("MAHFAL tool registry", () => {
  it("preserves all six built-in tools", () => {
    const builtIns = [
      "json-cleaner",
      "dns-lookup",
      "hash-generator",
      "workspace-list",
      "file-read",
      "git-status"
    ];

    const names = listTools().map(tool => tool.name);
    expect(names.filter(name => builtIns.includes(name))).toHaveLength(6);
  });

  it("includes the remaining explicitly generated tool", () => {
    expect(getTool("registration-repeat-check")).toBeDefined();
  });

  it("excludes unregistered generated tools", () => {
    expect(getTool("registration-probe")).toBeUndefined();
  });

  it("contains all six implemented tools", () => {
    const names = listTools().map(tool => tool.name);

    expect(names).toEqual(expect.arrayContaining([
      "json-cleaner",
      "dns-lookup",
      "hash-generator",
      "workspace-list",
      "file-read",
      "git-status"
    ]));
  });

  it("does not register unfinished git-diff", () => {
    expect(getTool("git-diff")).toBeUndefined();
  });

  it("returns implementations for registered tools", () => {
    for (const tool of listTools()) {
      expect(getTool(tool.name)).toBeDefined();
    }
  });

  it("returns undefined for unknown tools", () => {
    expect(getTool("unknown-tool")).toBeUndefined();
  });
});
