import { readdirSync } from "node:fs";
import {
  getWorkspaceRoot,
  type WorkspaceName
} from "../../../packages/core/workspaces.js";

const BLOCKED = new Set([
  ".git",
  ".env",
  ".ssh",
  ".gnupg",
  "node_modules",
  "__pycache__",
  "venv",
  ".venv",
  "secrets",
  "credentials",
  "backups",
  "models",
  "data",
  "logs"
]);

const MAX_ENTRIES = 100;

interface Input {
  workspace: WorkspaceName;
}

export function handleWorkspaceList(raw: unknown) {
  const input = raw as Input;
  const root = getWorkspaceRoot(input.workspace);

  const items = readdirSync(root, { withFileTypes: true })
    .filter((item) => {
      if (item.name.startsWith(".")) return false;
      if (BLOCKED.has(item.name.toLowerCase())) return false;
      return item.isFile() || item.isDirectory();
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const entries = items.slice(0, MAX_ENTRIES).map((item) => ({
    name: item.name,
    type: item.isDirectory() ? "directory" as const : "file" as const
  }));

  return {
    workspace: input.workspace,
    entries,
    count: entries.length,
    truncated: items.length > MAX_ENTRIES
  };
}
