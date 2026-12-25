import { ToolError } from "../../../packages/core/types.js";

type Category =
  | "android-test-environment"
  | "database-migration"
  | "networking"
  | "filesystem-security"
  | "assertion-behavior"
  | "async-timeout"
  | "other";

interface FailureGroup {
  signature: string;
  category: Category;
  count: number;
  test_names: string[];
}

const MAX_REPORT_LENGTH = 250000;
const MAX_LINES = 10000;
const MAX_GROUPS = 100;
const MAX_SAMPLES = 3;

function classify(message: string): Category {
  if (
    /not mocked|JSONObject|JSONArray|getApplication.*must not be null/i.test(message)
  ) {
    return "android-test-environment";
  }

  if (
    /SQLiteException|duplicate column|no such column|migration/i.test(message)
  ) {
    return "database-migration";
  }

  if (
    /EOFException|SocketException|ConnectException|UnknownHostException|BoundedUtf8LineReader/i.test(message)
  ) {
    return "networking";
  }

  if (
    /symlink|permission|ArtifactCache|overwrite|file.*readable|cache root/i.test(message)
  ) {
    return "filesystem-security";
  }

  if (/TimeoutCancellationException|timed out waiting/i.test(message)) {
    return "async-timeout";
  }

  if (
    /AssertionError|ComparisonFailure|expected:|Failed requirement|IllegalArgumentException/i.test(message)
  ) {
    return "assertion-behavior";
  }

  return "other";
}

function normalizeSignature(message: string): string {
  const value = message.trim();

  if (/not mocked/i.test(value)) {
    const method = value.match(/Method\s+([A-Za-z0-9_]+)\s+in\s+org\.json\.(JSONObject|JSONArray)/i);
    if (method) {
      return `Android local test: unmocked ${method[2]}.${method[1]}()`;
    }
  }

  if (/duplicate column name:/i.test(value)) {
    const column = value.match(/duplicate column name:\s*([A-Za-z0-9_]+)/i);
    return `SQLite migration: duplicate column ${column?.[1] ?? "unknown"}`;
  }

  if (/EOFException/i.test(value)) {
    return "Networking: EOFException";
  }

  if (/getApplication\(\).*must not be null/i.test(value)) {
    return "Android test environment: application context unavailable";
  }

  if (/TimeoutCancellationException/i.test(value)) {
    return "Async operation: timeout cancellation";
  }

  if (/AssertionError/i.test(value)) {
    return "Assertion failure";
  }

  if (/Failed requirement/i.test(value)) {
    return "Kotlin requirement failure";
  }

  return value.slice(0, 180);
}

function requiredReport(input: unknown): string {
  if (
    typeof input !== "object" ||
    input === null ||
    !("report_text" in input) ||
    typeof input.report_text !== "string"
  ) {
    throw new ToolError("INVALID_INPUT", "A report_text string is required.");
  }

  const report = input.report_text;

  if (report.length === 0 || report.length > MAX_REPORT_LENGTH) {
    throw new ToolError(
      "INVALID_INPUT",
      "Report must contain between 1 and 250000 characters."
    );
  }

  return report;
}

export function handleCircleCiDiagnostics(input: unknown) {
  const report = requiredReport(input);
  const lines = report.split(/\r?\n/);

  if (lines.length > MAX_LINES) {
    throw new ToolError(
      "REPORT_TOO_LARGE",
      `Report exceeds the ${MAX_LINES}-line safety limit.`
    );
  }

  const totalMatch = report.match(/Total tests:\s*(\d+)/i);
  const failedMatch = report.match(/Failed tests:\s*(\d+)/i);

  const groups = new Map<string, FailureGroup>();
  const classCounts = new Map<string, number>();
  let currentTest = "";
  let parsedFailureLines = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) continue;

    if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+Test\.[A-Za-z_$][\w$]*$/.test(line)) {
      currentTest = line;

      const parts = line.split(".");
      const className = parts.length >= 2 ? parts[parts.length - 2] : "Unknown";
      classCounts.set(className, (classCounts.get(className) ?? 0) + 1);
      continue;
    }

    if (
      /Exception|Error|AssertionError|ComparisonFailure|Failed requirement|expected:|must not be null/i.test(line)
    ) {
      parsedFailureLines++;

      const signature = normalizeSignature(line);
      const category = classify(line);

      let group = groups.get(signature);

      if (!group) {
        if (groups.size >= MAX_GROUPS) continue;

        group = {
          signature,
          category,
          count: 0,
          test_names: []
        };

        groups.set(signature, group);
      }

      group.count++;

      if (
        currentTest &&
        group.test_names.length < MAX_SAMPLES &&
        !group.test_names.includes(currentTest)
      ) {
        group.test_names.push(currentTest);
      }
    }
  }

  const sortedGroups = [...groups.values()].sort(
    (a, b) => b.count - a.count
  );

  const categoryCounts = new Map<Category, number>();

  for (const group of sortedGroups) {
    categoryCounts.set(
      group.category,
      (categoryCounts.get(group.category) ?? 0) + group.count
    );
  }

  const recommendations: Record<string, string> = {
    "android-test-environment":
      "Inspect local JVM test configuration. Check whether Android JSON APIs need a supported implementation or suitable test environment, and verify application context setup.",

    "database-migration":
      "Inspect migration ordering, schema version transitions and duplicate ALTER TABLE operations. Test upgrades from each supported historical schema.",

    "networking":
      "Inspect response-body framing, stream termination, mocked HTTP responses and EOF handling. Verify byte accounting at line boundaries.",

    "filesystem-security":
      "Inspect temporary-directory setup, symlink handling, exclusive file creation and platform-specific permission assertions.",

    "assertion-behavior":
      "Compare expected and actual values, inspect changed contracts and verify that negative tests still exercise the intended rejection path.",

    "async-timeout":
      "Inspect coroutine scheduling, cancellation propagation, test dispatchers and timeout assumptions.",

    "other":
      "Inspect the original stack trace and surrounding test context before assigning a root cause."
  };

  const categoryResults = [...categoryCounts.entries()]
    .map(([category, count]) => ({
      category,
      failure_occurrences: count,
      investigation: recommendations[category]
    }))
    .sort((a, b) => b.failure_occurrences - a.failure_occurrences);

  return {
    data: {
      report_title: lines.find(line => line.trim())?.trim() ?? "CI failure report",
      total_tests: totalMatch ? Number(totalMatch[1]) : null,
      reported_failed_tests: failedMatch ? Number(failedMatch[1]) : null,
      parsed_failure_lines: parsedFailureLines,
      unique_failure_signatures: groups.size,
      categories: categoryResults,
      failure_groups: sortedGroups.slice(0, 30),
      test_class_counts: [...classCounts.entries()]
        .map(([test_class, count]) => ({ test_class, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 30),
      limitations: [
        "A failure signature is not necessarily an independent root cause.",
        "Recommendations are hypotheses based on error text, not verified fixes.",
        "Historical reports do not establish that a defect still exists.",
        "Only a bounded sample of test names is retained per signature."
      ]
    }
  };
}
