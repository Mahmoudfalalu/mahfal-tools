import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleFileRead } from "../tools/developer/file-read/handler.js";
import { WORKSPACES } from "../packages/core/workspaces.js";

const temporaryFiles: string[] = [];

afterEach(() => {
  for (const file of temporaryFiles.splice(0)) {
    rmSync(file, { recursive: true, force: true });
  }
});

describe("file-read security", () => {
  it("reads an approved source file", () => {
    const result = handleFileRead({
      workspace: "mahfal-tools",
      file_path: "package.json"
    });

    expect(result.content).toContain("mahfal-tools");
    expect(result.bytes).toBeGreaterThan(0);
  });

  it("reads an approved Python file", () => {
    const result = handleFileRead({
      workspace: "mahfal-ai",
      file_path: "chat.py"
    });

    expect(result.content.length).toBeGreaterThan(0);
  });

  it("rejects unsupported file extensions", () => {
    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: "package-lock.json"
      })
    ).not.toThrow();

    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: "README.pdf"
      })
    ).toThrow();
  });

  it("rejects hidden and sensitive paths", () => {
    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: ".env"
      })
    ).toThrow();

    expect(() =>
      handleFileRead({
        workspace: "mahfal-ai",
        file_path: "data/mahfal_memory.db"
      })
    ).toThrow();
  });

  it("rejects directory traversal", () => {
    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: "../mahfal-ai/chat.py"
      })
    ).toThrow();
  });

  it("rejects files larger than 128 KB", () => {
    const root = WORKSPACES["mahfal-tools"];
    const name = `file-read-test-${Date.now()}.txt`;
    const file = join(root, name);
    temporaryFiles.push(file);

    writeFileSync(file, "A".repeat(128 * 1024 + 1));

    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: name
      })
    ).toThrow(/128 KB/);
  });

  it("rejects binary content", () => {
    const root = WORKSPACES["mahfal-tools"];
    const name = `file-read-binary-${Date.now()}.txt`;
    const file = join(root, name);
    temporaryFiles.push(file);

    writeFileSync(file, Buffer.from([65, 0, 66]));

    expect(() =>
      handleFileRead({
        workspace: "mahfal-tools",
        file_path: name
      })
    ).toThrow(/Binary content/);
  });
});
