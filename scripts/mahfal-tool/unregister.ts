import {
  readFile,
  writeFile,
  mkdir,
  rename,
  unlink
} from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const ROOT = process.cwd();
const GENERATED = resolve(ROOT, "tools/registry.generated.ts");

export async function unregisterTool(name: string): Promise<void> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error("Invalid tool name.");
  }

  const alias = name.replace(/-/g, "_");
  const current = await readFile(GENERATED, "utf8");

  const manifestLines = current.split("\n").filter(line =>
    line.startsWith(`import ${alias}_manifest from "../tools/`) &&
    line.endsWith(`/manifest.json" with { type: "json" };`)
  );

  const handlerLines = current.split("\n").filter(line =>
    line.startsWith(`import { handle as ${alias}_handle } from "../tools/`) &&
    line.endsWith(`/handler.js";`)
  );

  if (manifestLines.length !== 1 || handlerLines.length !== 1) {
    throw new Error(
      `Expected exactly one generated import pair for "${name}". Nothing changed.`
    );
  }

  const manifestPath = manifestLines[0].match(
    /from "\.\.\/tools\/([^"]+)\/manifest\.json"/
  )?.[1];

  const handlerPath = handlerLines[0].match(
    /from "\.\.\/tools\/([^"]+)\/handler\.js"/
  )?.[1];

  if (
    !manifestPath ||
    !handlerPath ||
    manifestPath !== handlerPath ||
    !manifestPath.endsWith(`/${name}`)
  ) {
    throw new Error("Generated import paths do not match. Aborting.");
  }

  const entryPattern = new RegExp(
    `\\n\\s*\\{\\s*manifest:\\s*${alias}_manifest\\s+as ToolManifest,\\s*handler:\\s*${alias}_handle\\s*\\},?`
  );

  const entries = current.match(entryPattern);

  if (!entries || current.match(entryPattern)?.length !== 1) {
    throw new Error(
      `Could not identify exactly one registry entry for "${name}". Aborting.`
    );
  }

  const rl = createInterface({ input: stdin, output: stdout });

  let answer: string;

  try {
    answer = await rl.question(
      `Unregister "${name}" from the MAHFAL API and MCP registry? Type UNREGISTER ${name}: `
    );
  } finally {
    rl.close();
  }

  if (answer !== `UNREGISTER ${name}`) {
    console.log("Cancelled. No changes made.");
    return;
  }

  let updated = current
    .replace(manifestLines[0] + "\n", "")
    .replace(handlerLines[0] + "\n", "")
    .replace(entryPattern, "");

  if (
    updated.includes(`${alias}_manifest`) ||
    updated.includes(`${alias}_handle`)
  ) {
    throw new Error("Unexpected remaining references. Aborting.");
  }

  const backupDirectory = resolve(
    ROOT,
    "backups",
    "tool-factory",
    "unregister"
  );

  await mkdir(backupDirectory, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = resolve(
    backupDirectory,
    `${timestamp}-${name}-registry.ts`
  );

  await writeFile(backupPath, current, { flag: "wx" });

  const temp = `${GENERATED}.${process.pid}.tmp`;

  try {
    await writeFile(temp, updated, { flag: "wx" });
    await rename(temp, GENERATED);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }

  console.log(`PASS: "${name}" unregistered.`);
  console.log("Registry backup:", backupPath);
  console.log("Tool source files were preserved.");
}
