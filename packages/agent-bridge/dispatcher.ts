import { randomUUID, createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  constants
} from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { execFile, spawn, type ChildProcess } from "node:child_process";

import type { AgentJob, AgentWorkspace } from "./job-store.js";
import { getWorkspaceRoot } from "../core/workspaces.js";
import { handleFileRead } from "../../tools/developer/file-read/handler.js";
import { handleGitStatus } from "../../tools/developer/git-status/handler.js";
import { handleWorkspaceList } from "../../tools/developer/workspace-list/handler.js";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 32 * 1024;
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 512 * 1024;

/**
 * Stop the complete process tree started for a fixed Agent Bridge operation.
 * POSIX workers run each command in a dedicated process group. Windows uses
 * taskkill /T because ChildProcess.kill() alone only targets the npm process.
 */
export function terminateProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    child.kill("SIGTERM");
    return;
  }

  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
    killer.unref();
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }

  // A child may ignore SIGTERM. Escalate against the same isolated process
  // group so descendants cannot outlive the worker's lease.
  const escalation = setTimeout(() => {
    try { process.kill(-pid, "SIGKILL"); } catch { /* group already exited */ }
  }, 1_500);
  escalation.unref();
}

const BLOCKED_NAMES = new Set([
  ".git", ".env", ".ssh", ".gnupg", "node_modules", "__pycache__",
  "venv", ".venv", "secrets", "credentials", "backups", "models",
  "data", "logs"
]);
const ALLOWED_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md",
  ".txt", ".py", ".html", ".css", ".yml", ".yaml", ".toml", ".sh",
  ".sql", ".xml", ".svg", ".gitignore", ".example"
]);

export interface EditPayload {
  file_path: string;
  content: string;
  mode: "create" | "replace";
}

export function validateEditPayload(value: unknown): EditPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Edit payload must be an object.");
  }
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).sort().join(",") !== "content,file_path,mode" ||
    typeof input.file_path !== "string" ||
    typeof input.content !== "string" ||
    (input.mode !== "create" && input.mode !== "replace")
  ) {
    throw new Error("Edit payload requires only file_path, content, and mode.");
  }
  if (
    !input.file_path.trim() ||
    input.file_path.length > 512 ||
    input.content.includes("\0") ||
    Buffer.byteLength(input.content, "utf8") > MAX_FILE_BYTES
  ) {
    throw new Error("Edit path or content is invalid or exceeds 128 KB.");
  }
  return input as unknown as EditPayload;
}

function resolveWriteTarget(workspace: AgentWorkspace, filePath: string) {
  if (
    !filePath.trim() ||
    filePath.includes("\\") ||
    isAbsolute(filePath)
  ) {
    throw new Error("Invalid relative file path.");
  }
  const parts = filePath.split("/");
  if (parts.some(part =>
    !part || part === "." || part === ".." || part.startsWith(".") ||
    BLOCKED_NAMES.has(part.toLowerCase())
  )) {
    throw new Error("Access to this path is restricted.");
  }

  const root = getWorkspaceRoot(workspace);
  const target = resolve(root, ...parts);
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Path is outside the permitted workspace.");
  }

  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = resolve(parent, part);
    const info = lstatSync(parent);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Parent path must be a real directory.");
    }
  }

  const filename = parts[parts.length - 1];
  const extension = filename.includes(".")
    ? `.${filename.split(".").pop()!.toLowerCase()}`
    : "";
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error("This file extension is not permitted.");
  }

  let existing: ReturnType<typeof lstatSync> | null = null;
  try {
    existing = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error("Only regular files can be edited.");
  }
  return { target, parent: resolve(target, ".."), existing };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Job execution was cancelled.");
}

function writeWorkspaceFile(
  workspace: AgentWorkspace,
  payload: EditPayload,
  signal?: AbortSignal
) {
  throwIfAborted(signal);
  const { target, parent, existing } = resolveWriteTarget(workspace, payload.file_path);
  if (payload.mode === "create" && existing) {
    throw new Error("File already exists; create mode will not overwrite it.");
  }
  if (payload.mode === "replace" && !existing) {
    throw new Error("File does not exist; replace mode will not create it.");
  }

  throwIfAborted(signal);
  const temporary = resolve(parent, `.mahfal-agent-${randomUUID()}.tmp`);
  const fd = openSync(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600
  );
  try {
    writeFileSync(fd, payload.content, { encoding: "utf8" });
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  try {
    throwIfAborted(signal);
    if (payload.mode === "create") {
      // link() is atomic and fails if another file already occupies the target.
      linkSync(temporary, target);
      unlinkSync(temporary);
    } else {
      const current = lstatSync(target);
      if (
        !existing ||
        current.isSymbolicLink() ||
        !current.isFile() ||
        current.dev !== existing.dev ||
        current.ino !== existing.ino
      ) {
        throw new Error("Target file changed during secure editing.");
      }
      // rename replaces the directory entry; it never follows a target symlink.
      renameSync(temporary, target);
    }
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* already moved or removed */ }
    throw error;
  }

  return {
    workspace,
    file_path: payload.file_path,
    mode: payload.mode,
    bytes: Buffer.byteLength(payload.content, "utf8"),
    sha256: createHash("sha256").update(payload.content, "utf8").digest("hex")
  };
}

function exactObject(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Job payload must be an object.");
  }
  const actual = Object.keys(value as object).sort();
  const expected = [...keys].sort();
  if (actual.join(",") !== expected.join(",")) {
    throw new Error(`Payload must contain exactly: ${expected.join(", ")}.`);
  }
}

async function runCommand(
  workspace: AgentWorkspace,
  executable: string,
  args: string[],
  signal?: AbortSignal
) {
  throwIfAborted(signal);
  if (workspace !== "mahfal-tools") {
    throw new Error("Tests and builds are only permitted in the mahfal-tools workspace.");
  }
  const cwd = getWorkspaceRoot(workspace);
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    LANG: "C",
    LC_ALL: "C",
    CI: "1",
    GIT_TERMINAL_PROMPT: "0"
  };
  try {
    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      let timedOut = false;
      let stdout = "";
      let stderr = "";
      let outputBytes = 0;
      let settled = false;
      let child: ChildProcess;

      const append = (current: string, chunk: Buffer | string) => {
        const value = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
        const remaining = Math.max(0, MAX_BUFFER - outputBytes);
        const accepted = Buffer.from(value, "utf8").subarray(0, remaining).toString("utf8");
        outputBytes += Buffer.byteLength(accepted, "utf8");
        return current + accepted;
      };
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => terminateProcessTree(child);
      const finishError = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        const failure = error as Error & {
          stdout?: string;
          stderr?: string;
        };
        failure.stdout = stdout;
        failure.stderr = stderr;
        if (timedOut) failure.message = "Command timed out.";
        reject(failure);
      };
      const timeout = setTimeout(() => {
        timedOut = true;
        terminateProcessTree(child);
      }, COMMAND_TIMEOUT_MS);
      timeout.unref();

      child = spawn(executable, args, {
        cwd,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = append(stdout, chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = append(stderr, chunk);
      });
      child.once("error", error => finishError(error));
      child.once("close", (code, closeSignal) => {
        // A command may exit while a script leaves descendants running with stdio
        // redirected. Clean up any remaining members of the isolated group.
        terminateProcessTree(child);
        if (settled) return;
        if (signal?.aborted) {
          finishError(new Error("Command aborted."));
          return;
        }
        if (timedOut) {
          finishError(new Error("Command timed out."));
          return;
        }
        if (code === 0) {
          settled = true;
          cleanup();
          resolve({ stdout, stderr });
          return;
        }
        const error = new Error(closeSignal
          ? `Command terminated by ${closeSignal}.`
          : `Command exited with code ${code ?? 1}.`) as Error & {
            exitCode?: number;
            stdout?: string;
            stderr?: string;
          };
        error.exitCode = code ?? 1;
        finishError(error);
      });

      if (signal?.aborted) {
        onAbort();
      } else {
        signal?.addEventListener("abort", onAbort, { once: true });
      }
    });
    return {
      exit_code: 0,
      stdout: result.stdout.slice(0, MAX_OUTPUT_CHARS),
      stderr: result.stderr.slice(0, MAX_OUTPUT_CHARS)
    };
  } catch (error) {
    const failure = error as Error & {
      exitCode?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      exit_code: failure.exitCode ?? 1,
      stdout: String(failure.stdout ?? "").slice(0, MAX_OUTPUT_CHARS),
      stderr: String(failure.stderr ?? failure.message ?? "Command failed.")
        .slice(0, MAX_OUTPUT_CHARS)
    };
  }
}
/**
 * Executes only fixed, reviewed operations. Job payloads are never interpreted
 * as executable commands or passed to a shell.
 */
export async function dispatchAgentJob(job: AgentJob, signal?: AbortSignal) {
  throwIfAborted(signal);
  if (job.status !== "running") {
    throw new Error("Only a claimed running job can be dispatched.");
  }

  switch (job.kind) {
    case "inspect": {
      exactObject(job.payload, ["file_path"]);
      if (typeof job.payload.file_path !== "string") {
        throw new Error("Inspect requires a file_path string.");
      }
      return handleFileRead({
        workspace: job.workspace,
        file_path: job.payload.file_path
      });
    }

    case "edit": {
      const payload = validateEditPayload(job.payload);
      return writeWorkspaceFile(job.workspace, payload, signal);
    }

    case "test": {
      exactObject(job.payload, ["suite"]);
      if (job.payload.suite !== "all" && job.payload.suite !== "agent-bridge") {
        throw new Error("Test suite must be all or agent-bridge.");
      }
      const cwd = getWorkspaceRoot(job.workspace);
      const vitestEntry = resolve(cwd, "node_modules/vitest/vitest.mjs");
      if (!existsSync(vitestEntry) || !lstatSync(vitestEntry).isFile()) {
        throw new Error("Local Vitest JavaScript entry point was not found.");
      }
      const args = job.payload.suite === "all"
        ? [vitestEntry, "run"]
        : [
          vitestEntry,
          "run",
          "tests/agent-job-store.test.ts",
          "tests/agent-bridge-device-registry.test.ts",
          "tests/agent-bridge-dispatcher.test.ts",
          "tests/agent-bridge-mcp-tools.test.ts",
          "tests/agent-bridge-pocketagent-client.test.ts",
          "tests/agent-bridge-remote-cli.test.ts",
          "tests/agent-bridge-remote-client.test.ts",
          "tests/agent-bridge-remote-observability.test.ts",
          "tests/agent-bridge-remote-worker.test.ts",
          "tests/agent-bridge-service.test.ts",
          "tests/agent-bridge-worker.test.ts",
          "tests/agent-relay-console-api.test.ts",
          "tests/agent-relay-console-validation.test.ts"
        ];
      return runCommand(job.workspace, process.execPath, args, signal);
    }

    case "build": {
      exactObject(job.payload, []);
      const cwd = getWorkspaceRoot(job.workspace);
      const typescriptEntry = resolve(cwd, "node_modules/typescript/bin/tsc");
      if (!existsSync(typescriptEntry) || !lstatSync(typescriptEntry).isFile()) {
        throw new Error("Local TypeScript compiler entry point was not found.");
      }
      return runCommand(
        job.workspace,
        process.execPath,
        [typescriptEntry, "-p", "tsconfig.json"],
        signal
      );
    }

    case "diagnose": {
      exactObject(job.payload, []);
      const [workspace, git] = await Promise.all([
        Promise.resolve(handleWorkspaceList({ workspace: job.workspace })),
        handleGitStatus({ workspace: job.workspace })
      ]);
      throwIfAborted(signal);
      return { workspace, git };
    }

    default:
      throw new Error("Unsupported agent job kind.");
  }
}
