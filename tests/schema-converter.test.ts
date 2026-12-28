import { describe, expect, it } from "vitest";
import {
  jsonSchemaToZod,
  jsonSchemaToZodObject
} from "../packages/core/schema-converter.js";

describe("JSON Schema to Zod converter", () => {
  it("handles required and optional properties", () => {
    const schema = jsonSchemaToZodObject({
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        active: { type: "boolean" }
      },
      required: ["name"],
      additionalProperties: false
    });

    expect(schema.safeParse({ name: "Mahfal" }).success).toBe(true);
    expect(schema.safeParse({ name: "Mahfal", active: true }).success).toBe(true);
    expect(schema.safeParse({ active: true }).success).toBe(false);
    expect(schema.safeParse({ name: "Mahfal", unsafe: true }).success).toBe(false);
  });

  it("handles enums", () => {
    const schema = jsonSchemaToZod({
      type: "string",
      enum: ["A", "AAAA", "MX"]
    });

    expect(schema.safeParse("MX").success).toBe(true);
    expect(schema.safeParse("TXT").success).toBe(false);
  });

  it("handles nullable values", () => {
    const schema = jsonSchemaToZod({
      type: ["string", "null"]
    });

    expect(schema.safeParse("main").success).toBe(true);
    expect(schema.safeParse(null).success).toBe(true);
    expect(schema.safeParse(12).success).toBe(false);
  });

  it("handles defaults", () => {
    const schema = jsonSchemaToZodObject({
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["validate", "pretty", "minify"],
          default: "pretty"
        }
      },
      required: [],
      additionalProperties: false
    });

    expect(schema.parse({})).toEqual({ operation: "pretty" });
  });

  it("handles nested objects and arrays", () => {
    const schema = jsonSchemaToZodObject({
      type: "object",
      properties: {
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              type: { type: "string", enum: ["file", "directory"] }
            },
            required: ["name", "type"],
            additionalProperties: false
          }
        }
      },
      required: ["entries"],
      additionalProperties: false
    });

    expect(schema.safeParse({
      entries: [{ name: "src", type: "directory" }]
    }).success).toBe(true);

    expect(schema.safeParse({
      entries: [{ name: "src", type: "invalid" }]
    }).success).toBe(false);
  });

  it("enforces unique array items", () => {
    const schema = jsonSchemaToZod({
      type: "array",
      items: { type: "string" },
      uniqueItems: true
    });

    expect(schema.safeParse(["A", "MX"]).success).toBe(true);
    expect(schema.safeParse(["A", "A"]).success).toBe(false);
  });

  it("supports dynamic object properties", () => {
    const schema = jsonSchemaToZod({
      type: "object",
      properties: {},
      additionalProperties: true
    });

    expect(schema.safeParse({ A: ["192.0.2.1"] }).success).toBe(true);
  });

  it("rejects unsupported schema keywords", () => {
    expect(() => jsonSchemaToZod({
      type: "string",
      pattern: "^[a-z]+$"
    })).toThrow("Unsupported JSON Schema keyword: pattern");
  });

  it("rejects non-object MCP input schemas", () => {
    expect(() => jsonSchemaToZodObject({
      type: "string"
    })).toThrow("MCP input schemas must have type object");
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

describe("Existing tool manifest compatibility", () => {
  it("converts every existing tool input schema", () => {
    const findManifests = (directory: string): string[] => {
      return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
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

      expect(
        () => jsonSchemaToZodObject(manifest.input_schema),
        `Failed to convert ${file}`
      ).not.toThrow();
    }
  });
});
