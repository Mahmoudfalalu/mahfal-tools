import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  constants
} from "node:fs";

import {
  resolveWorkspaceFile,
  type WorkspaceName
} from "../../../packages/core/workspaces.js";

const MAX_FILE_SIZE = 128 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".json", ".md", ".txt", ".py", ".html", ".css",
  ".yml", ".yaml", ".toml", ".sh", ".sql", ".xml",
  ".svg", ".gitignore", ".example"
]);

interface Input {
  workspace: WorkspaceName;
  file_path: string;
}

export function handleFileRead(raw: unknown) {
  const input = raw as Input;
  const filePath = resolveWorkspaceFile(
    input.workspace,
    input.file_path
  );

  const filename = input.file_path.split("/").pop() ?? "";
  const extension = filename.includes(".")
    ? `.${filename.split(".").pop()!.toLowerCase()}`
    : "";

  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error("This file extension is not permitted.");
  }

  const before = lstatSync(filePath);

  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error("Only regular files can be read.");
  }

  if (before.size > MAX_FILE_SIZE) {
    throw new Error("File exceeds the 128 KB size limit.");
  }

  const flags =
    constants.O_RDONLY |
    constants.O_NOFOLLOW |
    constants.O_NONBLOCK;

  const fd = openSync(filePath, flags);

  try {
    const opened = fstatSync(fd);

    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    ) {
      throw new Error("File changed during secure opening.");
    }

    if (opened.size > MAX_FILE_SIZE) {
      throw new Error("File exceeds the 128 KB size limit.");
    }

    const buffer = Buffer.alloc(MAX_FILE_SIZE + 1);
    const bytesRead = readSync(
      fd,
      buffer,
      0,
      MAX_FILE_SIZE + 1,
      0
    );

    if (bytesRead > MAX_FILE_SIZE) {
      throw new Error("File exceeds the 128 KB size limit.");
    }

    const content = new TextDecoder("utf-8", {
      fatal: true
    }).decode(buffer.subarray(0, bytesRead));

    if (content.includes("\0")) {
      throw new Error("Binary content is not permitted.");
    }

    return {
      workspace: input.workspace,
      file_path: input.file_path,
      bytes: bytesRead,
      content
    };
  } finally {
    closeSync(fd);
  }
}
