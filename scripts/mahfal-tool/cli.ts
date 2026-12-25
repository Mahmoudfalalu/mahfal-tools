import {
  access,
  readdir,
  readFile,
  mkdir,
  open,
  mkdtemp,
  unlink,
  rmdir,
  writeFile
} from "node:fs/promises";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { validateManifest } from "../../packages/core/manifest-validator.js";
import { unregisterTool } from "./unregister.js";
import { listTools } from "../../packages/core/registry.js";

const ROOT = process.cwd();

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function validateName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function validateRoot(): Promise<void> {
  const required = [
    "package.json",
    "tools",
    "packages/core/registry.ts",
    "packages/core/mcp-registration.ts",
    "scripts/mahfal-tool/cli.ts"
  ];

  for (const item of required) {
    if (!(await exists(resolve(ROOT, item)))) {
      throw new Error(
        `Invalid project root. Missing expected path: ${item}`
      );
    }
  }
}

function run(command: string, args: string[]): boolean {
  console.log(`\n$ ${command} ${args.join(" ")}`);

  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env
  });

  if (result.error) {
    console.error("Command error:", result.error.message);
  }

  return result.status === 0;
}

async function verify(): Promise<boolean> {
  console.log("\n========== TYPESCRIPT ==========");
  const typecheck = run("./node_modules/.bin/tsc", [
    "--noEmit",
    "-p",
    "tsconfig.json"
  ]);

  console.log("\n========== TESTS ==========");
  const tests = run("npm", ["test"]);

  console.log("\n========== BUILD ==========");
  const build = run("npm", ["run", "build"]);

  console.log("\n========== SUMMARY ==========");
  console.log("TypeScript:", typecheck ? "PASS" : "FAIL");
  console.log("Tests:", tests ? "PASS" : "FAIL");
  console.log("Build:", build ? "PASS" : "FAIL");

  return typecheck && tests && build;
}

async function approveCreation(name: string): Promise<boolean> {
  const rl = createInterface({ input: stdin, output: stdout });

  try {
    const answer = await rl.question(
      `\nApprove creation? Type CREATE ${name}: `
    );

    return answer === `CREATE ${name}`;
  } finally {
    rl.close();
  }
}

async function updateTransaction(
  manifestPath: string,
  data: object
): Promise<void> {
  await writeFile(
    manifestPath,
    JSON.stringify(data, null, 2) + "\n"
  );
}

async function scaffold(): Promise<void> {
  const name = option("name");
  const category = option("category") ?? "general";
  const description =
    option("description") ?? "Describe what this tool does.";

  if (!name || !validateName(name)) {
    throw new Error("Invalid or missing tool name.");
  }

  if (!/^[a-z][a-z0-9-]{0,31}$/.test(category)) {
    throw new Error("Invalid category.");
  }

  if (description.length > 200 || /[\r\n]/.test(description)) {
    throw new Error(
      "Description must be one line and not exceed 200 characters."
    );
  }

  const directory = resolve(ROOT, "tools", category, name);
  const categoryDirectory = resolve(ROOT, "tools", category);
  const relativeDirectory = `tools/${category}/${name}`;

  const files = [
    `${relativeDirectory}/manifest.json`,
    `${relativeDirectory}/handler.ts`,
    `${relativeDirectory}/GUIDE.md`
  ];

  console.log("\n========== DEVELOPMENT PLAN ==========");
  console.log("Tool:", name);
  console.log("Category:", category);
  console.log("Description:", description);
  console.log("\nProposed files:");

  let conflict = await exists(directory);

  for (const file of files) {
    const found = await exists(resolve(ROOT, file));

    console.log(found ? "[CONFLICT]" : "[NEW]", file);

    if (found) conflict = true;
  }

  if (conflict) {
    throw new Error(
      "Existing tool directory or files detected. Nothing was changed."
    );
  }

  console.log("\nRegistry and MCP registration will NOT be modified in v1.");

  const manifest = {
    name,
    version: "1.0.0",
    description,
    category,
    mode: "sync",
    timeout_ms: 5000,
    input_schema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    },
    output_schema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false
    }
  };

  const validation = validateManifest(manifest);

  console.log("\n========== MANIFEST VALIDATION ==========");

  if (!validation.valid) {
    for (const error of validation.errors) {
      console.error(`[${error.code}] ${error.path}: ${error.message}`);
    }

    throw new Error(
      "Manifest validation failed. No tool files were created."
    );
  }

  console.log("PASS: Proposed tool manifest is valid.");

  if (process.argv[2] === "plan") {
    console.log("\nPLAN COMPLETE. No files were modified.");
    return;
  }

  if (!(await approveCreation(name))) {
    console.log("Cancelled. No files were created.");
    return;
  }

  const handler = `import type { ToolContext } from "../../../packages/core/types.js";

export function handle(input: unknown, context: ToolContext) {
  // TODO: Implement tool logic.
  return {};
}
`;

  const guide = `# ${name}

${description}

## Input

Document the input schema.

## Output

Document the output schema.

## Security

Document permissions, restrictions and execution limits.

## Tests

Add regression tests before registration.
`;

  const transactionRoot = resolve(
    ROOT,
    "backups",
    "tool-factory",
    "transactions"
  );

  await mkdir(transactionRoot, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const transactionDirectory = await mkdtemp(
    resolve(transactionRoot, `${timestamp}-${name}-`)
  );

  const transactionManifest = resolve(
    transactionDirectory,
    "transaction.json"
  );

  const transaction = {
    tool: name,
    category,
    created_at: new Date().toISOString(),
    status: "prepared",
    files,
    registration_modified: false,
    existing_files_modified: false
  };

  // Record the transaction before creating project files.
  await updateTransaction(transactionManifest, transaction);

  const createdFiles: string[] = [];
  let directoryCreated = false;

  try {
    await mkdir(categoryDirectory, { recursive: true });

    // Exclusive creation prevents replacing an existing tool directory.
    await mkdir(directory);
    directoryCreated = true;

    const outputs = [
      ["manifest.json", JSON.stringify(manifest, null, 2) + "\n"],
      ["handler.ts", handler],
      ["GUIDE.md", guide]
    ] as const;

    for (const [filename, content] of outputs) {
      const path = resolve(directory, filename);
      const fileHandle = await open(path, "wx");

      // Track the file immediately after exclusive creation succeeds.
      createdFiles.push(path);

      try {
        await fileHandle.writeFile(content);
      } finally {
        await fileHandle.close();
      }
    }

    await updateTransaction(transactionManifest, {
      ...transaction,
      status: "created",
      completed_at: new Date().toISOString()
    });
  } catch (error) {
    console.error("\nCreation failed. Starting safe cleanup.");

    for (const path of createdFiles.reverse()) {
      try {
        await unlink(path);
        console.log("Removed transaction file:", path);
      } catch (cleanupError) {
        console.error("Could not remove:", path, cleanupError);
      }
    }

    if (directoryCreated) {
      try {
        await rmdir(directory);
        console.log("Removed empty tool directory.");
      } catch (cleanupError) {
        console.error(
          "Could not remove tool directory:",
          cleanupError
        );
      }
    }

    try {
      await updateTransaction(transactionManifest, {
        ...transaction,
        status: "failed",
        failed_at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
        cleanup_attempted: true
      });
    } catch (backupError) {
      console.error("Could not update transaction record:", backupError);
    }

    throw error;
  }

  console.log("\nTOOL SCAFFOLD CREATED.");
  console.log("Transaction record:", transactionManifest);
  console.log("Existing files were not modified.");
  console.log("Registration remains a separate approved operation.");

  console.log("\nRunning verification.");

  const passed = await verify();

  if (!passed) {
    console.error(
      "\nVERIFICATION FAILED. The created tool has been preserved."
    );
    console.error("Review the errors before proceeding.");
    process.exitCode = 1;
    return;
  }

  console.log("\nALL VERIFICATION CHECKS PASSED.");
}


async function listToolInventory(): Promise<void> {
  const registered = new Set(listTools().map(tool => tool.name));
  const unregistered = new Set<string>();

  const backupDirectory = resolve(
    ROOT, "backups", "tool-factory", "unregister"
  );

  try {
    const backups = await readdir(backupDirectory);

    for (const file of backups) {
      const match = file.match(
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+)-registry\.ts$/
      );

      if (match) unregistered.add(match[1]);
    }
  } catch {
    // No unregister backups exist yet.
  }

  const categories = await readdir(resolve(ROOT, "tools"), {
    withFileTypes: true
  });

  const inventory: {
    name: string;
    category: string;
    status: string;
  }[] = [];

  for (const category of categories) {
    if (!category.isDirectory()) continue;

    const categoryPath = resolve(ROOT, "tools", category.name);
    const entries = await readdir(categoryPath, {
      withFileTypes: true
    });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const manifestPath = resolve(
        categoryPath, entry.name, "manifest.json"
      );

      try {
        const manifest = JSON.parse(
          await readFile(manifestPath, "utf8")
        );

        if (manifest.name !== entry.name) continue;

        let status = "Scaffolded — not registered";

        if (registered.has(entry.name)) {
          status = "REGISTERED";
        } else if (unregistered.has(entry.name)) {
          status = "UNREGISTERED";
        }

        inventory.push({
          name: entry.name,
          category: category.name,
          status
        });
      } catch {
        console.warn(
          `WARNING: Could not read manifest: ${manifestPath}`
        );
      }
    }
  }

  inventory.sort((a, b) => a.name.localeCompare(b.name));

  console.log("\n========== MAHFAL TOOL INVENTORY ==========");

  for (const status of [
    "REGISTERED",
    "UNREGISTERED",
    "Scaffolded — not registered"
  ]) {
    const items = inventory.filter(tool => tool.status === status);

    console.log(`\n${status} (${items.length})`);

    for (const tool of items) {
      console.log(`  ${tool.name} [${tool.category}]`);
    }
  }

  console.log("\nTOTAL:", inventory.length);
  console.log("Registered:", registered.size);
  console.log("Read-only operation. No files modified.");
}



async function doctorTool(jsonOutput = false, quiet = false, strict = false): Promise<void> {
  let passed = 0;
  let warnings = 0;
  let failed = 0;
  const names = new Map<string, string>();
  const checks: { status: string; label: string }[] = [];

  const check = (
    label: string,
    valid: boolean,
    severity: "FAIL" | "WARN" = "FAIL"
  ) => {
    const status = valid ? "PASS" : severity;
    checks.push({ status, label });

    if (status === "PASS") passed++;
    else if (status === "WARN") warnings++;
    else failed++;

    if (!jsonOutput && !quiet) console.log(`${status}: ${label}`);
  };

  if (!jsonOutput && !quiet) {
    console.log("\n========== MAHFAL TOOL FACTORY DOCTOR ==========");
  }

  const registered = new Set(listTools().map(tool => tool.name));
  const backupDirectory = resolve(
    ROOT, "backups", "tool-factory", "unregister"
  );
  const unregistered = new Set<string>();

  try {
    const backups = await readdir(backupDirectory);
    for (const file of backups) {
      const match = file.match(
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(.+)-registry\.ts$/
      );
      if (match) unregistered.add(match[1]);
    }
  } catch {
    // No unregister backups.
  }

  const categories = await readdir(resolve(ROOT, "tools"), {
    withFileTypes: true
  });

  for (const category of categories) {
    if (!category.isDirectory()) continue;

    const categoryPath = resolve(ROOT, "tools", category.name);
    const entries = await readdir(categoryPath, {
      withFileTypes: true
    });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const directory = resolve(categoryPath, entry.name);
      const manifestPath = resolve(directory, "manifest.json");

      if (!(await exists(manifestPath))) continue;

      let manifest: unknown;

      try {
        manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      } catch {
        check(`${entry.name}: manifest JSON parses`, false);
        continue;
      }

      const report = validateManifest(manifest);
      check(`${entry.name}: manifest valid`, report.valid);

      if (
        typeof manifest === "object" &&
        manifest !== null &&
        "name" in manifest &&
        typeof manifest.name === "string"
      ) {
        const name = manifest.name;
        const previous = names.get(name);

        check(
          `${entry.name}: manifest name matches directory`,
          name === entry.name
        );

        check(
          `${entry.name}: unique tool name`,
          !previous
        );

        if (!previous) names.set(name, category.name);
      }

      check(
        `${entry.name}: handler.ts exists`,
        await exists(resolve(directory, "handler.ts"))
      );

      check(
        `${entry.name}: GUIDE.md exists`,
        await exists(resolve(directory, "GUIDE.md")),
        "WARN"
      );

      const isRegistered = registered.has(entry.name);
      const wasUnregistered = unregistered.has(entry.name);

      check(
        `${entry.name}: registration state is consistent`,
        !(isRegistered && wasUnregistered)
      );
    }
  }

  const generatedPath = resolve(ROOT, "tools", "registry.generated.ts");
  let generated = "";

  try {
    generated = await readFile(generatedPath, "utf8");
    check("Generated registry exists", true);
    check(
      "Generated registry has generatedTools export",
      /export\s+const\s+generatedTools\s*:\s*ToolDefinition\[\]/.test(generated)
    );
    check(
      "Generated registry has no duplicate tool import aliases",
      (() => {
        const aliases = [...generated.matchAll(
          /import\s+\{\s*handle\s+as\s+(\w+)\s*\}/g
        )].map(match => match[1]);
        return aliases.length === new Set(aliases).size;
      })()
    );
  } catch {
    check("Generated registry exists", false);
  }

  const result = failed > 0
    ? "ISSUES FOUND"
    : warnings > 0
      ? "HEALTHY WITH WARNINGS"
      : "HEALTHY";

  if (jsonOutput) {
    console.log(JSON.stringify({
      result,
      summary: { passed, warnings, failed },
      checks,
      readOnly: true
    }, null, 2));
  } else if (quiet) {
    console.log(result);
  } else {
    console.log("\n========== DOCTOR SUMMARY ==========");
    console.log("Passed:", passed);
    console.log("Warnings:", warnings);
    console.log("Failed:", failed);
    console.log("Result:", result);
    console.log("Read-only diagnostic. No files modified.");
  }

  if (failed > 0 || (strict && warnings > 0)) process.exitCode = 1;
}

async function inspectTool(name: string): Promise<void> {
  if (!validateName(name)) {
    throw new Error("Invalid or missing tool name. Use --name NAME.");
  }

  const categories = await readdir(resolve(ROOT, "tools"), {
    withFileTypes: true
  });

  const matches: { category: string; directory: string }[] = [];

  for (const category of categories) {
    if (!category.isDirectory()) continue;

    const directory = resolve(ROOT, "tools", category.name, name);
    const manifestPath = resolve(directory, "manifest.json");

    if (await exists(manifestPath)) {
      matches.push({
        category: category.name,
        directory
      });
    }
  }

  if (matches.length === 0) {
    throw new Error(`Tool "${name}" was not found.`);
  }

  if (matches.length !== 1) {
    throw new Error(`Multiple tool directories found for "${name}".`);
  }

  const { category, directory } = matches[0];
  const manifestPath = resolve(directory, "manifest.json");
  const handlerPath = resolve(directory, "handler.ts");
  const guidePath = resolve(directory, "GUIDE.md");

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const validation = validateManifest(manifest);

  const registered = listTools().some(tool => tool.name === name);
  let previouslyUnregistered = false;

  const backupDirectory = resolve(
    ROOT, "backups", "tool-factory", "unregister"
  );

  try {
    const backups = await readdir(backupDirectory);
    previouslyUnregistered = backups.some(file =>
      file.match(
        /^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z-(.+)-registry\\.ts$/
      )?.[1] === name
    );
  } catch {
    // No unregister backups exist.
  }

  const registrationStatus = registered
    ? "REGISTERED"
    : previouslyUnregistered
      ? "UNREGISTERED"
      : "SCAFFOLDED — NOT REGISTERED";

  console.log("\\n========== MAHFAL TOOL INSPECTION ==========");
  console.log("Name:", name);
  console.log("Category:", category);
  console.log("Registration:", registrationStatus);
  console.log("Directory:", directory);

  console.log("\n========== MANIFEST ==========");
  console.log(JSON.stringify(manifest, null, 2));

  console.log("\n========== VALIDATION ==========");
  console.log("Manifest:", validation.valid ? "PASS" : "FAIL");

  if (!validation.valid) {
    for (const error of validation.errors) {
      console.log(`[${error.code}] ${error.path}: ${error.message}`);
    }
  }

  console.log("\n========== FILES ==========");
  console.log("manifest.json:", "PRESENT");
  console.log("handler.ts:", await exists(handlerPath) ? "PRESENT" : "MISSING");
  console.log("GUIDE.md:", await exists(guidePath) ? "PRESENT" : "MISSING");

  console.log("\nRead-only operation. No files modified.");
}

async function main(): Promise<void> {
  const command = process.argv[2];

  await validateRoot();

  switch (command) {
    case "plan":
    case "create":
      await scaffold();
      break;

    case "doctor":
      await doctorTool(
        process.argv.includes("--json"),
        process.argv.includes("--quiet"),
        process.argv.includes("--strict")
      );
      break;

    case "inspect":
      await inspectTool(option("name") ?? "");
      break;

    case "list":
      await listToolInventory();
      break;

    case "unregister":
      await unregisterTool(option("name") ?? "");
      break;

    case "check":
      if (!run("./node_modules/.bin/tsc", [
        "--noEmit",
        "-p",
        "tsconfig.json"
      ])) {
        process.exitCode = 1;
      }
      break;

    case "test":
      if (!run("npm", ["test"])) process.exitCode = 1;
      break;

    case "build":
      if (!run("npm", ["run", "build"])) process.exitCode = 1;
      break;

    case "verify":
      if (!(await verify())) process.exitCode = 1;
      break;

    default:
      console.log(`
MAHFAL TOOL FACTORY v1

Commands:
  doctor  Diagnose tool ecosystem health (read-only)
  inspect --name NAME  Inspect one tool
  list    Show tool inventory
  plan    --name NAME [--category CATEGORY] [--description TEXT]
  create  --name NAME [--category CATEGORY] [--description TEXT]
  check
  test
  build
  verify
  unregister --name NAME

Examples:
  npx tsx scripts/mahfal-tool/cli.ts plan --name git-diff --category developer

  npx tsx scripts/mahfal-tool/cli.ts create --name git-diff --category developer
`);
  }
}

main().catch(error => {
  console.error("\nERROR:", error.message);
  process.exitCode = 1;
});
