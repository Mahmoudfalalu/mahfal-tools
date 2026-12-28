import { Ajv, type AnySchema } from "ajv";
import {
  jsonSchemaToZod,
  jsonSchemaToZodObject
} from "./schema-converter.js";

export interface ManifestValidationError {
  code: string;
  path: string;
  message: string;
}

export interface ManifestValidationReport {
  valid: boolean;
  tool?: string;
  errors: ManifestValidationError[];
}

const ajv = new Ajv({
  allErrors: true,
  strict: false
});

const TOOL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SUPPORTED_CATEGORIES = new Set([
  "general",
  "developer",
  "network",
  "security",
  "data"
]);

const CATEGORY = /^[a-z][a-z0-9-]{0,31}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" &&
    value !== null &&
    !Array.isArray(value);
}

export function validateManifest(
  manifest: unknown
): ManifestValidationReport {
  const errors: ManifestValidationError[] = [];

  const addError = (
    code: string,
    path: string,
    message: string
  ) => {
    errors.push({ code, path, message });
  };

  if (!isRecord(manifest)) {
    return {
      valid: false,
      errors: [{
        code: "INVALID_MANIFEST",
        path: "$",
        message: "Manifest must be a JSON object."
      }]
    };
  }

  const name = manifest.name;

  if (typeof name !== "string" || !TOOL_NAME.test(name)) {
    addError(
      "INVALID_NAME",
      "name",
      "Tool name must use lowercase letters, numbers, and single hyphens."
    );
  }

  if (
    typeof manifest.version !== "string" ||
    !SEMVER.test(manifest.version)
  ) {
    addError(
      "INVALID_VERSION",
      "version",
      "Version must use semantic versioning, such as 1.0.0."
    );
  }

  if (
    typeof manifest.description !== "string" ||
    manifest.description.trim().length === 0 ||
    manifest.description.length > 200 ||
    manifest.description.includes("\n")
  ) {
    addError(
      "INVALID_DESCRIPTION",
      "description",
      "Description must be a non-empty, single-line string of at most 200 characters."
    );
  }

  if (
    typeof manifest.category !== "string" ||
    !CATEGORY.test(manifest.category) ||
    !SUPPORTED_CATEGORIES.has(manifest.category)
  ) {
    addError(
      "INVALID_CATEGORY",
      "category",
      "Category must start with a lowercase letter and contain only lowercase letters, numbers, or hyphens."
    );
  }

  if (manifest.mode !== "sync" && manifest.mode !== "async") {
    addError(
      "INVALID_MODE",
      "mode",
      "Mode must be either sync or async."
    );
  }

  if (
    !Number.isSafeInteger(manifest.timeout_ms) ||
    (manifest.timeout_ms as number) <= 0
  ) {
    addError(
      "INVALID_TIMEOUT",
      "timeout_ms",
      "Timeout must be a positive safe integer."
    );
  }

  const validateSchema = (
    value: unknown,
    path: "input_schema" | "output_schema",
    isMcpInput: boolean
  ) => {
    if (!isRecord(value)) {
      addError(
        "INVALID_SCHEMA",
        path,
        "Schema must be a JSON object."
      );
      return;
    }

    try {
      if (!ajv.validateSchema(value as AnySchema)) {
        addError(
          "INVALID_JSON_SCHEMA",
          path,
          ajv.errorsText(ajv.errors, { separator: "; " })
        );
        return;
      }

      ajv.compile(value as AnySchema);
    } catch (error) {
      addError(
        "INVALID_JSON_SCHEMA",
        path,
        error instanceof Error ? error.message : "Schema compilation failed."
      );
      return;
    }

    try {
      if (isMcpInput) {
        jsonSchemaToZodObject(value);
      } else {
        jsonSchemaToZod(value);
      }
    } catch (error) {
      addError(
        "UNSUPPORTED_SCHEMA",
        path,
        error instanceof Error ? error.message : "Schema conversion failed."
      );
    }
  };

  validateSchema(manifest.input_schema, "input_schema", true);
  validateSchema(manifest.output_schema, "output_schema", false);

  return {
    valid: errors.length === 0,
    ...(typeof name === "string" ? { tool: name } : {}),
    errors
  };
}
