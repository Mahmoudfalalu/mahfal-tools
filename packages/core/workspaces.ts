import {
  lstatSync,
  realpathSync
} from "node:fs";

import {
  homedir
} from "node:os";

import {
  isAbsolute,
  relative,
  resolve,
  sep
} from "node:path";

export const WORKSPACES = {
  "mahfal-tools": resolve(homedir(), "mahfal-tools"),
  "mahfal-ai": resolve(homedir(), "mahfal-ai")
} as const;

export type WorkspaceName = keyof typeof WORKSPACES;

const BLOCKED_NAMES = new Set([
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

export function getWorkspaceRoot(name: WorkspaceName): string {
  const root = WORKSPACES[name];

  const info = lstatSync(root);

  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Workspace root is not a permitted directory.");
  }

  const actual = realpathSync(root);

  if (actual !== root) {
    throw new Error("Workspace root resolution failed.");
  }

  return root;
}

export function resolveWorkspaceFile(
  workspace: WorkspaceName,
  filePath: string
): string {
  if (
    typeof filePath !== "string" ||
    !filePath.trim() ||
    filePath.includes("\\") ||
    isAbsolute(filePath)
  ) {
    throw new Error("Invalid relative file path.");
  }

  const parts = filePath.split("/");

  if (
    parts.some(part =>
      !part ||
      part === "." ||
      part === ".." ||
      part.startsWith(".") ||
      BLOCKED_NAMES.has(part.toLowerCase())
    )
  ) {
    throw new Error("Access to this path is restricted.");
  }

  const root = getWorkspaceRoot(workspace);
  const target = resolve(root, ...parts);
  const rel = relative(root, target);

  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    throw new Error("Path is outside the permitted workspace.");
  }

  let current = root;

  for (const part of parts) {
    current = resolve(current, part);

    const info = lstatSync(current);

    if (info.isSymbolicLink()) {
      throw new Error("Symbolic links are not permitted.");
    }
  }

  const info = lstatSync(target);

  if (!info.isFile()) {
    throw new Error("Only regular files can be accessed.");
  }

  return target;
}
