import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, chmodSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPrivateCredentialDirectories, validateRelayConsoleJob } from "../packages/agent-bridge/relay-console.js";

const temporaryDirectories: string[] = [];
function makeConfigTree() {
  const root = mkdtempSync(join(tmpdir(), "mahfal-console-credentials-"));
  temporaryDirectories.push(root);
  const config = join(root, ".config");
  const credentials = join(config, "mahfal-tools");
  mkdirSync(config, { mode: 0o700 });
  mkdirSync(credentials, { mode: 0o700 });
  chmodSync(config, 0o700);
  chmodSync(credentials, 0o700);
  return { root, config, credentials };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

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

describe("MAHFAL Agent Console credential directory security", () => {
  it("accepts private, real .config and mahfal-tools directories", () => {
    const { config, credentials } = makeConfigTree();
    expect(() => assertPrivateCredentialDirectories(config, credentials)).not.toThrow();
  });

  it("rejects a symlinked .config directory", () => {
    const { root, config, credentials } = makeConfigTree();
    const link = join(root, "config-link");
    symlinkSync(config, link);
    expect(() => assertPrivateCredentialDirectories(link, credentials)).toThrow();
  });

  it("rejects a symlinked mahfal-tools directory", () => {
    const { root, config, credentials } = makeConfigTree();
    const link = join(root, "credentials-link");
    symlinkSync(credentials, link);
    expect(() => assertPrivateCredentialDirectories(config, link)).toThrow();
  });

  it("rejects group/world-accessible .config permissions", () => {
    const { config, credentials } = makeConfigTree();
    chmodSync(config, 0o755);
    expect(() => assertPrivateCredentialDirectories(config, credentials)).toThrow();
  });

  it("rejects group/world-accessible mahfal-tools permissions", () => {
    const { config, credentials } = makeConfigTree();
    chmodSync(credentials, 0o755);
    expect(() => assertPrivateCredentialDirectories(config, credentials)).toThrow();
  });
});
