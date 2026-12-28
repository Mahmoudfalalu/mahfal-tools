import { describe, expect, it } from "vitest";
import {
  resolveWorkspaceFile,
  getWorkspaceRoot
} from "../packages/core/workspaces.js";

describe("workspace security", () => {
  it("resolves an approved mahfal-tools file", () => {
    expect(
      resolveWorkspaceFile("mahfal-tools", "package.json")
    ).toContain("/mahfal-tools/package.json");
  });

  it("resolves an approved mahfal-ai file", () => {
    expect(
      resolveWorkspaceFile("mahfal-ai", "chat.py")
    ).toContain("/mahfal-ai/chat.py");
  });

  it("rejects directory traversal", () => {
    expect(() =>
      resolveWorkspaceFile("mahfal-tools", "../mahfal-ai/chat.py")
    ).toThrow();
  });

  it("rejects absolute paths", () => {
    expect(() =>
      resolveWorkspaceFile("mahfal-tools", "/etc/passwd")
    ).toThrow();
  });

  it("rejects hidden files", () => {
    expect(() =>
      resolveWorkspaceFile("mahfal-tools", ".env")
    ).toThrow();
  });

  it("rejects sensitive directories", () => {
    expect(() =>
      resolveWorkspaceFile("mahfal-ai", "data/mahfal_memory.db")
    ).toThrow();

    expect(() =>
      resolveWorkspaceFile("mahfal-tools", "node_modules/typescript/package.json")
    ).toThrow();
  });

  it("rejects empty paths", () => {
    expect(() =>
      resolveWorkspaceFile("mahfal-tools", "")
    ).toThrow();
  });

  it("returns the approved workspace root", () => {
    expect(getWorkspaceRoot("mahfal-tools")).toContain("/mahfal-tools");
    expect(getWorkspaceRoot("mahfal-ai")).toContain("/mahfal-ai");
  });
});
