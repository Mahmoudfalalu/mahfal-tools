import {
  readFile,
  writeFile,
  rename
} from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { validateManifest } from "../../packages/core/manifest-validator.js";
import { listTools } from "../../packages/core/registry.js";

const ROOT = process.cwd();
const GENERATED = resolve(ROOT, "tools/registry.generated.ts");

async function main() {
  const nameIndex = process.argv.indexOf("--name");
  const name = nameIndex >= 0 ? process.argv[nameIndex + 1] : undefined;

  if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error("Usage: register.ts --name TOOL_NAME");
  }

  const matches = listTools();

  if (matches.some(tool => tool.name === name)) {
    throw new Error(`Tool "${name}" is already registered.`);
  }

  const categoryDirectories = await import("node:fs/promises")
    .then(fs => fs.readdir(resolve(ROOT, "tools"), { withFileTypes: true }));

  let category: string | undefined;

  for (const entry of categoryDirectories) {
    if (!entry.isDirectory()) continue;

    try {
      await readFile(resolve(ROOT, "tools", entry.name, name, "manifest.json"));
      category = entry.name;
      break;
    } catch {}
  }

  if (!category) {
    throw new Error(`No scaffolded tool found: ${name}`);
  }

  const directory = resolve(ROOT, "tools", category, name);
  const manifestPath = resolve(directory, "manifest.json");
  const handlerPath = resolve(directory, "handler.ts");

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const validation = validateManifest(manifest);

  if (!validation.valid) {
    throw new Error(
      validation.errors.map(error =>
        `${error.path}: ${error.message}`
      ).join("\n")
    );
  }

  if (manifest.name !== name || manifest.category !== category) {
    throw new Error("Manifest name/category does not match its directory.");
  }

  const handlerModule = await import(pathToFileURL(handlerPath).href);

  if (typeof handlerModule.handle !== "function") {
    throw new Error('Handler must export a function named "handle".');
  }

  const current = await readFile(GENERATED, "utf8");

  const registryPattern =
    /export const generatedTools: ToolDefinition\[\] = \[([\s\S]*?)\];/g;
  const registryMatches = [...current.matchAll(registryPattern)];

  if (
    registryMatches.length !== 1 ||
    !current.includes('import type { ToolDefinition')
  ) {
    throw new Error("Generated registry has unexpected contents. Aborting.");
  }

  const rl = createInterface({ input: stdin, output: stdout });

  let answer: string;

  try {
    answer = await rl.question(
      `Register "${name}" in the MAHFAL API and MCP registry? Type REGISTER ${name}: `
    );
  } finally {
    rl.close();
  }

  if (answer !== `REGISTER ${name}`) {
    console.log("Cancelled. No changes made.");
    return;
  }

  const alias = name.replace(/-/g, "_");
  const manifestImport = `../tools/${category}/${name}/manifest.json`;
  const handlerImport = `../tools/${category}/${name}/handler.js`;

  const importBlock = `
import ${alias}_manifest from "${manifestImport}" with { type: "json" };
import { handle as ${alias}_handle } from "${handlerImport}";
`;

  const entry = `
  {
    manifest: ${alias}_manifest as ToolManifest,
    handler: ${alias}_handle
  },`;

  const typeImport =
    'import type { ToolDefinition, ToolManifest } from "../packages/core/types.js";';

  let updated = current;

  if (!updated.includes(typeImport)) {
    const originalTypeImport =
      'import type { ToolDefinition } from "../packages/core/types.js";';

    if (!updated.includes(originalTypeImport)) {
      throw new Error("Cannot safely update generated registry imports.");
    }

    updated = updated.replace(originalTypeImport, typeImport);
  }

  if (updated.includes(`import ${alias}_manifest`)) {
    throw new Error(`Generated import for "${name}" already exists.`);
  }

  updated = updated.replace(
    typeImport,
    `${typeImport}${importBlock}`
  );

  const arrayMatch = updated.match(
    /export const generatedTools: ToolDefinition\[\] = \[([\s\S]*?)\];/
  );

  if (!arrayMatch) {
    throw new Error("Could not safely locate generated tool entries.");
  }

  const existingEntries = arrayMatch[1].trimEnd();
  const separator = existingEntries ? "\n" : "";

  updated = updated.replace(
    arrayMatch[0],
    `export const generatedTools: ToolDefinition[] = [${existingEntries}${separator}${entry}\n];`
  );

  const temp = `${GENERATED}.${process.pid}.tmp`;
  await writeFile(temp, updated, { flag: "wx" });

  try {
    await rename(temp, GENERATED);
  } catch (error) {
    const fs = await import("node:fs/promises");
    await fs.unlink(temp).catch(() => {});
    throw error;
  }

  console.log(`PASS: "${name}" registered.`);
  console.log("The tool is now available through the shared registry.");
}

main().catch(error => {
  console.error("\nREGISTRATION FAILED:", error.message);
  process.exitCode = 1;
});
