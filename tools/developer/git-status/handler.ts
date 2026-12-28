import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  getWorkspaceRoot,
  type WorkspaceName
} from "../../../packages/core/workspaces.js";

const execFileAsync = promisify(execFile);

const MAX_ENTRIES = 200;
const MAX_BUFFER = 128 * 1024;

interface Input {
  workspace: WorkspaceName;
}

interface StatusEntry {
  modified: string[];
  added: string[];
  deleted: string[];
  untracked: string[];
  renamed: string[];
}

function emptyStatus(): StatusEntry {
  return {
    modified: [],
    added: [],
    deleted: [],
    untracked: [],
    renamed: []
  };
}

export function parseStatus(output: string): StatusEntry {
  const status = emptyStatus();
  const fields = output.split("\0");

  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry || entry.length < 4) continue;

    const code = entry.slice(0, 2);
    const file = entry.slice(3);

    if (!file) continue;

    if (code === "??") {
      status.untracked.push(file);
    } else if (code.includes("R")) {
      const original = fields[++i] ?? "";
      status.renamed.push(`${original} -> ${file}`);
    } else if (code.includes("C")) {
      const original = fields[++i] ?? "";
      status.renamed.push(`${original} -> ${file}`);
    } else if (code.includes("D")) {
      status.deleted.push(file);
    } else if (code.includes("A")) {
      status.added.push(file);
    } else if (code.includes("M") || code.includes("T")) {
      status.modified.push(file);
    }
  }

  return status;
}
export function limitStatus(status: StatusEntry) {
  let remaining = MAX_ENTRIES;
  let truncated = false;

  const result = emptyStatus();

  for (const key of Object.keys(status) as (keyof StatusEntry)[]) {
    const values = status[key];
    const selected = values.slice(0, remaining);

    result[key] = selected;
    remaining -= selected.length;

    if (selected.length < values.length) {
      truncated = true;
    }
  }

  return { ...result, truncated };
}

export async function handleGitStatus(raw: unknown) {
  const input = raw as Input;
  const root = getWorkspaceRoot(input.workspace);

  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    LANG: "C",
    LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null"
  };

  const git = async (args: string[]) => {
    return execFileAsync(
      "git",
      [
        "-c", "core.fsmonitor=false",
        "-c", "core.untrackedCache=false",
        ...args
      ],
      {
        cwd: root,
        env,
        timeout: 5000,
        maxBuffer: MAX_BUFFER,
        encoding: "utf8"
      }
    );
  };

  try {
    const repository = await git([
      "rev-parse",
      "--is-inside-work-tree"
    ]);

    if (repository.stdout.trim() !== "true") {
      throw new Error("Not a Git working tree.");
    }

    const branchResult = await git([
      "branch",
      "--show-current"
    ]);

    const statusResult = await git([
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all"
    ]);

    const parsed = parseStatus(statusResult.stdout);
    const limited = limitStatus(parsed);

    const total =
      parsed.modified.length +
      parsed.added.length +
      parsed.deleted.length +
      parsed.untracked.length +
      parsed.renamed.length;

    return {
      workspace: input.workspace,
      is_git_repository: true,
      branch: branchResult.stdout.trim() || null,
      is_clean: total === 0,
      modified: limited.modified,
      added: limited.added,
      deleted: limited.deleted,
      untracked: limited.untracked,
      renamed: limited.renamed,
      truncated: limited.truncated
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";

    if (
      message.includes("Not a Git working tree") ||
      message.includes("not a git repository") ||
      message.includes("fatal: not a git repository")
    ) {
      return {
        workspace: input.workspace,
        is_git_repository: false,
        branch: null,
        is_clean: null,
        ...emptyStatus(),
        truncated: false
      };
    }

    throw new Error("Unable to inspect Git repository.");
  }
}
