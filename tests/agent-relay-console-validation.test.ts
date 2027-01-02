import { describe, expect, it } from "vitest";
import { validateRelayConsoleJob } from "../packages/agent-bridge/relay-console.js";

describe("MAHFAL Agent Console job validation", () => {
  it("accepts an empty diagnose payload", () => {
    expect(() => validateRelayConsoleJob({
      kind: "diagnose", workspace: "mahfal-tools", payload: {}
    })).not.toThrow();
  });

  it("accepts supported inspect and edit payloads", () => {
    expect(() => validateRelayConsoleJob({
      kind: "inspect", workspace: "mahfal-ai", payload: { file_path: "README.md" }
    })).not.toThrow();
    expect(() => validateRelayConsoleJob({
      kind: "edit", workspace: "mahfal-ai",
      payload: { file_path: "notes/todo.md", content: "hello", mode: "create" }
    })).not.toThrow();
  });

  it("rejects traversal and sensitive paths", () => {
    for (const filePath of ["../README.md", ".env", "data/private.txt", "src\\\\secret.ts", "/etc/passwd"]) {
      expect(() => validateRelayConsoleJob({
        kind: "inspect", workspace: "mahfal-tools", payload: { file_path: filePath }
      })).toThrow();
    }
  });

  it("rejects unsupported fields and oversized edit payloads", () => {
    expect(() => validateRelayConsoleJob({
      kind: "diagnose", workspace: "mahfal-tools", payload: { command: "id" }
    })).toThrow();
    expect(() => validateRelayConsoleJob({
      kind: "edit", workspace: "mahfal-tools",
      payload: { file_path: "README.md", content: "x".repeat(128 * 1024 + 1), mode: "replace" }
    })).toThrow();
  });

  it("restricts test and build operations to mahfal-tools", () => {
    expect(() => validateRelayConsoleJob({
      kind: "test", workspace: "mahfal-ai", payload: { suite: "all" }
    })).toThrow("Tests are currently restricted to the mahfal-tools workspace.");
    expect(() => validateRelayConsoleJob({
      kind: "build", workspace: "mahfal-ai", payload: {}
    })).toThrow("Builds are currently restricted to the mahfal-tools workspace.");
  });
});
