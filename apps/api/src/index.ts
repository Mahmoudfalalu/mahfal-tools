import express from "express";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";
import { getTool, listTools } from "../../../packages/core/registry.js";
import { runTool } from "../../../packages/core/runner.js";
import { ToolError } from "../../../packages/core/types.js";
import { createLogShare, readLogShare } from "../../../packages/core/log-sharing.js";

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
  allowedHeaders: ["Authorization", "Content-Type", "X-File-Name"],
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

  const match = /^Bearer\\s+([^\\s]+)$/i.exec(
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

// Upload text logs using the normal API bearer token. The returned random
// capability URL expires after 24 hours and is intentionally read-only.
app.post(
  "/api/log-shares",
  requireApiToken,
  express.raw({ type: ["text/plain", "application/octet-stream"], limit: "5mb" }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
      return res.status(415).json({
        error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Upload a text log as text/plain or application/octet-stream." }
      });
    }

    try {
      const share = await createLogShare(
        req.body,
        req.get("x-file-name") ?? "circleci-pipeline.log"
      );
      return res.status(201).json({
        share_id: share.id,
        download_path: "/shared-logs/" + share.id,
        expires_at: share.expiresAt,
        max_bytes: 5 * 1024 * 1024
      });
    } catch (error) {
      const e = error instanceof ToolError
        ? error
        : new ToolError("LOG_SHARE_FAILED", "Could not create the temporary log share.", 500);
      return res.status(e.statusCode).json({
        error: { code: e.code, message: e.message }
      });
    }
  }
);

// Anyone holding the unguessable share ID can read the log until expiry.
// No directory listing, write, delete, or arbitrary path access is exposed.
app.get("/shared-logs/:id", async (req, res) => {
  try {
    const share = await readLogShare(req.params.id);
    if (!share) {
      return res.status(404).json({
        error: { code: "LOG_SHARE_NOT_FOUND", message: "This log share is missing or has expired." }
      });
    }

    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", 'attachment; filename="circleci-log.txt"');
    return res.type("text/plain; charset=utf-8").send(share.content);
  } catch {
    return res.status(500).json({
      error: { code: "LOG_SHARE_READ_FAILED", message: "Could not read this log share." }
    });
  }
});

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
