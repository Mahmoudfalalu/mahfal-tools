import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "../packages/core/manifest-validator.js";

const validManifest = {
  name: "developer-test",
  version: "1.0.0",
  description: "Test developer manifest validation.",
  category: "developer",
  mode: "sync",
  timeout_ms: 5000,
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" }
    },
    required: ["name"],
    additionalProperties: false
  },
  output_schema: {
    type: "object",
    properties: {
      success: { type: "boolean" }
    },
    required: ["success"],
    additionalProperties: false
  }
};

describe("Manifest validator", () => {
  it("accepts a valid developer manifest", () => {
    const result = validateManifest(validManifest);

    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects a non-object manifest", () => {
    const result = validateManifest(null);

    expect(result.valid).toBe(false);
    expect(result.errors[0].code).toBe("INVALID_MANIFEST");
  });

  it("rejects invalid tool names", () => {
    const result = validateManifest({
      ...validManifest,
      name: "Invalid Name!"
    });

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.code === "INVALID_NAME")).toBe(true);
  });

  it("rejects invalid semantic versions", () => {
    const result = validateManifest({
      ...validManifest,
      version: "version-one"
    });

    expect(result.errors.some(e => e.code === "INVALID_VERSION")).toBe(true);
  });

  it("rejects unsupported categories", () => {
    const result = validateManifest({
      ...validManifest,
      category: "unknown"
    });

    expect(result.errors.some(e => e.code === "INVALID_CATEGORY")).toBe(true);
  });

  it("accepts the developer category", () => {
    const result = validateManifest({
      ...validManifest,
      category: "developer"
    });

    expect(result.valid).toBe(true);
  });

  it("rejects invalid execution modes", () => {
    const result = validateManifest({
      ...validManifest,
      mode: "background"
    });

    expect(result.errors.some(e => e.code === "INVALID_MODE")).toBe(true);
  });

  it("rejects invalid timeouts", () => {
    const result = validateManifest({
      ...validManifest,
      timeout_ms: 0
    });

    expect(result.errors.some(e => e.code === "INVALID_TIMEOUT")).toBe(true);
  });

  it("rejects unsupported JSON Schema keywords", () => {
    const result = validateManifest({
      ...validManifest,
      input_schema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            pattern: "^[a-z]+$"
          }
        },
        additionalProperties: false
      }
    });

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.code === "UNSUPPORTED_SCHEMA")).toBe(true);
  });

  it("rejects non-object MCP input schemas", () => {
    const result = validateManifest({
      ...validManifest,
      input_schema: { type: "string" }
    });

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.code === "UNSUPPORTED_SCHEMA")).toBe(true);
  });
});

describe("Existing tool manifest validation", () => {
  it("validates every existing tool manifest", () => {
    const findManifests = (directory: string): string[] => {
      return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const fullPath = join(directory, entry.name);

        if (entry.isDirectory()) {
          return findManifests(fullPath);
        }

        return entry.name === "manifest.json" ? [fullPath] : [];
      });
    };

    const manifests = findManifests("tools");

    expect(manifests.length).toBeGreaterThanOrEqual(7);

    for (const file of manifests) {
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      const result = validateManifest(manifest);

      expect(
        result.valid,
        `${file}: ${JSON.stringify(result.errors)}`
      ).toBe(true);
    }
  });
});
