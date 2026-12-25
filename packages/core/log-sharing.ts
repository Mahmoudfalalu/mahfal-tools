import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ToolError } from "./types.js";

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const SHARE_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const ALLOWED_EXTENSIONS = new Set([".txt", ".log", ".json", ".xml", ".csv"]);

type ShareMetadata = {
  id: string;
  createdAt: string;
  expiresAt: string;
  fileName: string;
};

export type LogShareCreated = {
  id: string;
  expiresAt: string;
};

export type LogShareContent = {
  content: string;
  fileName: string;
};

function storageDirectory(): string {
  return resolve(process.env.MAHFAL_LOG_SHARE_DIR ?? "data/shared-logs");
}

function safeFileName(input: string): string {
  const leaf = input.split(/[\\/]/).pop() ?? "";
  const cleaned = leaf.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  const extension = cleaned.slice(cleaned.lastIndexOf(".")).toLowerCase();
  if (!cleaned || !ALLOWED_EXTENSIONS.has(extension)) {
    throw new ToolError(
      "LOG_FILE_TYPE_NOT_ALLOWED",
      "Only .txt, .log, .json, .xml and .csv text files can be shared.",
      415
    );
  }
  return cleaned;
}

async function removeShare(directory: string, id: string): Promise<void> {
  await Promise.all([
    rm(resolve(directory, id + ".txt"), { force: true }),
    rm(resolve(directory, id + ".json"), { force: true })
  ]);
}

async function pruneExpired(directory: string): Promise<void> {
  const names = await readdir(directory).catch(() => []);
  const now = Date.now();
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!TOKEN_PATTERN.test(id)) continue;
    try {
      const metadata = JSON.parse(
        await readFile(resolve(directory, name), "utf8")
      ) as ShareMetadata;
      if (!Number.isFinite(Date.parse(metadata.expiresAt)) ||
          Date.parse(metadata.expiresAt) <= now) {
        await removeShare(directory, id);
      }
    } catch {
      await removeShare(directory, id);
    }
  }
}

export async function createLogShare(
  bytes: Uint8Array,
  originalFileName: string
): Promise<LogShareCreated> {
  if (bytes.byteLength === 0) {
    throw new ToolError("EMPTY_LOG_FILE", "The log file is empty.", 400);
  }
  if (bytes.byteLength > MAX_LOG_BYTES) {
    throw new ToolError("LOG_FILE_TOO_LARGE", "The log file exceeds the 5 MB limit.", 413);
  }

  const fileName = safeFileName(originalFileName);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ToolError("LOG_FILE_NOT_UTF8", "Only UTF-8 text logs are supported. ZIP and binary files are not accepted.", 415);
  }
  if (content.includes("\u0000")) {
    throw new ToolError("LOG_FILE_NOT_TEXT", "Binary content is not accepted.", 415);
  }

  const directory = storageDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await pruneExpired(directory);

  const id = randomBytes(32).toString("hex");
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SHARE_TTL_MS).toISOString();
  const metadata: ShareMetadata = { id, createdAt, expiresAt, fileName };

  await writeFile(resolve(directory, id + ".txt"), content, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx"
  });
  try {
    await writeFile(resolve(directory, id + ".json"), JSON.stringify(metadata), {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx"
    });
  } catch (error) {
    await rm(resolve(directory, id + ".txt"), { force: true });
    throw error;
  }

  return { id, expiresAt };
}

export async function readLogShare(id: string): Promise<LogShareContent | null> {
  if (!TOKEN_PATTERN.test(id)) return null;

  const directory = storageDirectory();
  let metadata: ShareMetadata;
  try {
    metadata = JSON.parse(
      await readFile(resolve(directory, id + ".json"), "utf8")
    ) as ShareMetadata;
  } catch {
    return null;
  }

  if (metadata.id !== id || !Number.isFinite(Date.parse(metadata.expiresAt)) ||
      Date.parse(metadata.expiresAt) <= Date.now()) {
    await removeShare(directory, id);
    return null;
  }

  try {
    return {
      content: await readFile(resolve(directory, id + ".txt"), "utf8"),
      fileName: metadata.fileName
    };
  } catch {
    return null;
  }
}
