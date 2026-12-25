import { z, type ZodTypeAny } from "zod";

type JsonSchema = Record<string, any>;

const SUPPORTED_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "default",
  "description",
  "title",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties"
]);

function assertSupported(schema: JsonSchema): void {
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) {
      throw new Error(`Unsupported JSON Schema keyword: ${key}`);
    }
  }
}

function convertEnum(values: unknown[]): ZodTypeAny {
  if (values.length === 0) {
    throw new Error("JSON Schema enum cannot be empty.");
  }

  const literals = values.map((value) => z.literal(value as any));

  if (literals.length === 1) {
    return literals[0];
  }

  return z.union(literals as unknown as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]);
}

function convertObject(schema: JsonSchema): ZodTypeAny {
  const properties = schema.properties ?? {};
  const required = new Set<string>(schema.required ?? []);
  const shape: Record<string, ZodTypeAny> = {};

  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    throw new Error("Object properties must be a JSON object.");
  }

  for (const key of required) {
    if (!(key in properties)) {
      throw new Error(`Required property "${key}" is not defined.`);
    }
  }

  for (const [key, propertySchema] of Object.entries(properties)) {
    let field = convertSchema(propertySchema as JsonSchema);

    if (!required.has(key) && (propertySchema as JsonSchema).default === undefined) {
      field = field.optional();
    }

    shape[key] = field;
  }

  let result: any = z.object(shape);

  if (schema.minProperties !== undefined) {
    result = result.min(schema.minProperties);
  }

  if (schema.maxProperties !== undefined) {
    result = result.max(schema.maxProperties);
  }

  if (schema.additionalProperties === false) {
    result = result.strict();
  } else if (
    schema.additionalProperties &&
    typeof schema.additionalProperties === "object"
  ) {
    result = result.catchall(convertSchema(schema.additionalProperties));
  } else if (schema.additionalProperties === true) {
    result = result.passthrough();
  } else if (Object.keys(properties).length === 0) {
    result = z.record(z.string(), z.unknown());
  }

  return result;
}

function convertSingleType(type: string, schema: JsonSchema): ZodTypeAny {
  switch (type) {
    case "object":
      return convertObject(schema);

    case "array": {
      if (!schema.items) {
        throw new Error("Array schemas must define items.");
      }

      let result: any = z.array(convertSchema(schema.items));

      if (schema.minItems !== undefined) {
        result = result.min(schema.minItems);
      }

      if (schema.maxItems !== undefined) {
        result = result.max(schema.maxItems);
      }

      if (schema.uniqueItems === true) {
        result = result.superRefine((items: unknown[], context: any) => {
          const seen = new Set<string>();

          items.forEach((item, index) => {
            const key = JSON.stringify(item);

            if (seen.has(key)) {
              context.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Array items must be unique.",
                path: [index]
              });
            }

            seen.add(key);
          });
        });
      }

      return result;
    }

    case "string": {
      let result: any = z.string();

      if (schema.minLength !== undefined) {
        result = result.min(schema.minLength);
      }

      if (schema.maxLength !== undefined) {
        result = result.max(schema.maxLength);
      }

      return result;
    }

    case "number":
    case "integer": {
      let result: any = z.number();

      if (type === "integer") {
        result = result.int();
      }

      if (schema.minimum !== undefined) {
        result = result.min(schema.minimum);
      }

      if (schema.maximum !== undefined) {
        result = result.max(schema.maximum);
      }

      if (schema.exclusiveMinimum !== undefined) {
        result = result.gt(schema.exclusiveMinimum);
      }

      if (schema.exclusiveMaximum !== undefined) {
        result = result.lt(schema.exclusiveMaximum);
      }

      return result;
    }

    case "boolean":
      return z.boolean();

    case "null":
      return z.null();

    default:
      throw new Error(`Unsupported JSON Schema type: ${type}`);
  }
}

function convertSchema(schema: JsonSchema): ZodTypeAny {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error("A valid JSON Schema object is required.");
  }

  assertSupported(schema);

  let result: ZodTypeAny;

  if (Array.isArray(schema.enum)) {
    result = convertEnum(schema.enum);
  } else {
    const types = Array.isArray(schema.type)
      ? schema.type
      : [schema.type];

    if (!types[0]) {
      throw new Error("JSON Schema must define a type or enum.");
    }

    const nonNullTypes = types.filter((type: string) => type !== "null");
    const allowsNull = types.includes("null");

    if (nonNullTypes.length === 0) {
      result = z.null();
    } else if (nonNullTypes.length === 1) {
      result = convertSingleType(nonNullTypes[0], schema);
    } else {
      const alternatives = nonNullTypes.map((type: string) =>
        convertSingleType(type, schema)
      );

      result = z.union(
        alternatives as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]
      );
    }

    if (allowsNull && nonNullTypes.length > 0) {
      result = result.nullable();
    }
  }

  if (schema.default !== undefined) {
    result = result.default(schema.default);
  }

  if (schema.description) {
    result = result.describe(schema.description);
  }

  return result;
}

export function jsonSchemaToZod(schema: JsonSchema): ZodTypeAny {
  return convertSchema(schema);
}

export function jsonSchemaToZodObject(schema: JsonSchema): ZodTypeAny {
  if (schema.type !== "object") {
    throw new Error("MCP input schemas must have type object.");
  }

  const result = jsonSchemaToZod(schema);

  if (!(result instanceof z.ZodObject)) {
    throw new Error("Converted MCP input schema must be a Zod object.");
  }

  return result;
}
