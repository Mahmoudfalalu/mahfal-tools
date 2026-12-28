import express from "express";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";
import { getTool, listTools } from "../../../packages/core/registry.js";
import { runTool } from "../../../packages/core/runner.js";
import { ToolError } from "../../../packages/core/types.js";

export const app = express();

const allowedOrigins = new Set(
  (process.env.MAHFAL_API_CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  maxAge: 600
}));

app.use(express.json({ limit: "1mb" }));

// Public health check; does not expose tools or secrets.
app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "mahfal-tools-api" });
});

// Protect API access with a server-side bearer token.
function requireApiToken(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const expected = process.env.MAHFAL_API_TOKEN;

  if (!expected || Buffer.byteLength(expected) < 32) {
    return res.status(503).json({
      error: {
        code: "API_AUTH_NOT_CONFIGURED",
        message: "API authentication is not configured."
      }
    });
  }

  const match = /^Bearer\s+([^\s]+)$/i.exec(
    req.get("authorization") ?? ""
  );

  const supplied = Buffer.from(match?.[1] ?? "");
  const expectedBuffer = Buffer.from(expected);

  const valid =
    supplied.length === expectedBuffer.length &&
    timingSafeEqual(supplied, expectedBuffer);

  if (!valid) {
    return res.status(401).json({
      error: {
        code: "UNAUTHORIZED",
        message: "A valid bearer token is required."
      }
    });
  }

  next();
}

app.get("/api/tools", requireApiToken, (_req, res) => {
  res.json({ tools: listTools() });
});

app.post("/api/tools/:name", requireApiToken, async (req, res) => {
  const toolName = Array.isArray(req.params.name)
    ? req.params.name[0]
    : req.params.name;
  const tool = getTool(toolName);

  if (!tool) {
    return res.status(404).json({
      error: {
        code: "TOOL_NOT_FOUND",
        message: "Unknown tool."
      }
    });
  }

  try {
    return res.json(await runTool(tool, req.body));
  } catch (error) {
    const e =
      error instanceof ToolError
        ? error
        : new ToolError(
            "INTERNAL_ERROR",
            "Unexpected server error.",
            500
          );

    return res.status(e.statusCode).json({
      error: {
        code: e.code,
        message: e.message,
        details: e.details
      }
    });
  }
});

// Default to loopback. Configure HOST=0.0.0.0 only for
// an intentionally exposed, authenticated deployment.
if (process.env.NODE_ENV !== "test") {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";

  app.listen(port, host, () => {
    console.log(`MAHFAL Tools API listening on http://${host}:${port}`);
  });
}
