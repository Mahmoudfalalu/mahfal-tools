import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogShare, readLogShare } from "../packages/core/log-sharing.js";

let directory = "";
const previousDirectory = process.env.MAHFAL_LOG_SHARE_DIR;

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
  if (previousDirectory === undefined) delete process.env.MAHFAL_LOG_SHARE_DIR;
  else process.env.MAHFAL_LOG_SHARE_DIR = previousDirectory;
});

async function setup() {
  directory = await mkdtemp(join(tmpdir(), "mahfal-log-share-"));
  process.env.MAHFAL_LOG_SHARE_DIR = directory;
}

describe("temporary log sharing", () => {
  it("creates an unguessable share and reads its text", async () => {
    await setup();
    const created = await createLogShare(
      new TextEncoder().encode("CircleCI failed: test assertion"),
      "pipeline-100-failures.txt"
    );
    expect(created.id).toMatch(/^[a-f0-9]{64}$/);
    expect(Date.parse(created.expiresAt)).toBeGreaterThan(Date.now());

    const result = await readLogShare(created.id);
    expect(result?.content).toContain("CircleCI failed");
  });

  it("does not allow path traversal or unknown IDs", async () => {
    await setup();
    expect(await readLogShare("../../etc/passwd")).toBeNull();
  });

  it("rejects unsupported extensions", async () => {
    await setup();
    await expect(createLogShare(new TextEncoder().encode("x"), "logs.zip"))
      .rejects.toMatchObject({ code: "LOG_FILE_TYPE_NOT_ALLOWED" });
  });

  it("rejects binary and invalid UTF-8 content", async () => {
    await setup();
    await expect(createLogShare(new Uint8Array([0, 1, 2]), "logs.txt"))
      .rejects.toMatchObject({ code: "LOG_FILE_NOT_TEXT" });
    await expect(createLogShare(new Uint8Array([0xff, 0xfe]), "logs.txt"))
      .rejects.toMatchObject({ code: "LOG_FILE_NOT_UTF8" });
  });

  it("rejects oversized files", async () => {
    await setup();
    await expect(createLogShare(new Uint8Array(5 * 1024 * 1024 + 1), "logs.txt"))
      .rejects.toMatchObject({ code: "LOG_FILE_TOO_LARGE" });
  });

  it("removes expired shares on read", async () => {
    await setup();
    const created = await createLogShare(new TextEncoder().encode("old log"), "old.log");
    const metadataPath = join(directory, created.id + ".json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    metadata.expiresAt = new Date(Date.now() - 1000).toISOString();
    await (await import("node:fs/promises")).writeFile(metadataPath, JSON.stringify(metadata));
    expect(await readLogShare(created.id)).toBeNull();
  });
});
