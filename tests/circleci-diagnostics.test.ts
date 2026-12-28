import { describe, expect, it } from "vitest";
import manifest from "../tools/ci/circleci-diagnostics/manifest.json" with {type:"json"};
import { handleCircleCiDiagnostics } from "../tools/ci/circleci-diagnostics/handler.js";
import { runTool } from "../packages/core/runner.js";
import type { ToolDefinition } from "../packages/core/types.js";

const tool: ToolDefinition = {
  manifest: manifest as ToolDefinition["manifest"],
  handler: handleCircleCiDiagnostics
};

type DiagnosticsOutput = {
  data: {
    total_tests: number | null;
    reported_failed_tests: number | null;
    parsed_failure_lines: number;
    unique_failure_signatures: number;
    failure_groups: Array<{
      signature: string;
      category: string;
      count: number;
    }>;
    categories: Array<{ category: string }>;
    limitations: string[];
  };
};

async function runDiagnostics(input: { report_text: string }) {
  return runTool<DiagnosticsOutput>(tool, input);
}

describe("circleci-diagnostics", () => {
  it("groups repeated Android JSON mocking errors", async () => {
    const result = await runDiagnostics({
      report_text: [
        "Pipeline #100",
        "Total tests: 100",
        "Failed tests: 2",
        "com.example.McpInputSchemaValidatorTest.firstTest",
        "java.lang.RuntimeException: Method put in org.json.JSONObject not mocked.",
        "com.example.McpInputSchemaValidatorTest.secondTest",
        "java.lang.RuntimeException: Method put in org.json.JSONObject not mocked."
      ].join("\n")
    });

    expect(result.result.data).toMatchObject({
      total_tests: 100,
      reported_failed_tests: 2,
      parsed_failure_lines: 2,
      unique_failure_signatures: 1
    });

    expect(result.result.data.failure_groups[0]).toMatchObject({
      signature: "Android local test: unmocked JSONObject.put()",
      category: "android-test-environment",
      count: 2
    });
  });

  it("recognizes duplicate database migration columns", async () => {
    const result = await runDiagnostics({
      report_text:
        "android.database.sqlite.SQLiteException: duplicate column name: previousHash"
    });

    expect(result.result.data.failure_groups[0]).toMatchObject({
      signature: "SQLite migration: duplicate column previousHash",
      category: "database-migration",
      count: 1
    });
  });

  it("groups EOF failures as networking issues", async () => {
    const result = await runDiagnostics({
      report_text: "java.io.EOFException"
    });

    expect(result.result.data.categories[0].category).toBe("networking");
  });

  it("classifies missing Android application context correctly", async () => {
    const result = await runDiagnostics({
      report_text:
        "java.lang.NullPointerException: getApplication(...) must not be null"
    });

    expect(result.result.data.categories[0]).toMatchObject({
      category: "android-test-environment",
      failure_occurrences: 1
    });
  });

  it("rejects oversized reports", async () => {
    await expect(
      runDiagnostics({ report_text: "x".repeat(250001) })
    ).rejects.toThrow();
  });

  it("does not treat historical failure counts as verified root causes", async () => {
    const result = await runDiagnostics({
      report_text: "java.lang.AssertionError"
    });

    expect(result.result.data.limitations).toContain(
      "Historical reports do not establish that a defect still exists."
    );
  });
});
