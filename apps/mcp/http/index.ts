import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { registerMahfalTools } from "../../../packages/core/mcp-registration.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.MAHFAL_MCP_PORT ?? 8788);
const MAX_SESSIONS = 10;
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MCP_TOKEN = process.env.MAHFAL_MCP_TOKEN;

if (!MCP_TOKEN || MCP_TOKEN.length < 32) {
  console.error("MAHFAL_MCP_TOKEN is missing or too short. Use a random token of at least 32 characters.");
  process.exit(1);
}

type Session = {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActive: number;
};

const sessions = new Map<string, Session>();

function authenticate(req: Request, res: Response, next: NextFunction) {
  const authorization = req.headers.authorization ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  const supplied = Buffer.from(match?.[1] ?? "");
  const expected = Buffer.from(MCP_TOKEN!);

  const valid =
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected);

  if (!valid) {
    res.status(401).json({
      error: "Unauthorized",
      message: "A valid bearer token is required."
    });
    return;
  }

  next();
}

function createMcpServer() {
  const server = new McpServer({
    name: "mahfal-tools-http",
    version: "1.0.0"
  });

  registerMahfalTools(server);

  return server;
}

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "mahfal-tools-mcp",
    active_sessions: sessions.size
  });
});

app.use("/mcp", authenticate);

app.post("/mcp", async (req, res) => {
  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
      const session = sessions.get(sessionId);
      if (!session) {
        res.status(404).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Session not found" },
          id: null
        });
        return;
      }

      session.lastActive = Date.now();
      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    if (!isInitializeRequest(req.body)) {
      res.status(400).json({
        error: "Bad Request",
        message: "A new MCP session must begin with an initialize request."
      });
      return;
    }

    if (sessions.size >= MAX_SESSIONS) {
      res.status(503).json({
        error: "Session limit reached",
        message: "Try again later."
      });
      return;
    }

    const server = createMcpServer();

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, {
          server,
          transport,
          lastActive: Date.now()
        });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      }
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP POST request failed:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: "MCP request failed." });
    }
  }
});

app.get("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  if (!sessionId) {
    res.status(400).send("Missing MCP session ID.");
    return;
  }

  const session = sessions.get(sessionId);
  if (!session) {
    res.status(404).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Session not found" },
      id: null
    });
    return;
  }

  session.lastActive = Date.now();

  try {
    await session.transport.handleRequest(req, res);
  } catch (error) {
    console.error("MCP GET request failed:", error);
    if (!res.headersSent) res.status(500).send("MCP request failed.");
  }
});

app.delete("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  if (!sessionId) {
    res.status(400).send("Missing MCP session ID.");
    return;
  }

  const session = sessions.get(sessionId);
  if (!session) {
    res.status(404).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Session not found" },
      id: null
    });
    return;
  }

  try {
    await session.transport.handleRequest(req, res);
    sessions.delete(sessionId);
  } catch (error) {
    console.error("MCP DELETE request failed:", error);
    if (!res.headersSent) res.status(500).send("Session termination failed.");
  }
});

const cleanupTimer = setInterval(async () => {
  const cutoff = Date.now() - IDLE_TIMEOUT_MS;

  for (const [id, session] of sessions) {
    if (session.lastActive < cutoff) {
      try {
        await session.transport.close();
        await session.server.close();
      } catch (error) {
        console.error("Session cleanup failed:", error);
      } finally {
        sessions.delete(id);
      }
    }
  }
}, 60_000);

const httpServer = app.listen(PORT, HOST, () => {
  console.log(`MAHFAL MCP HTTP listening on http://${HOST}:${PORT}/mcp`);
  console.log("Authentication: enabled");
  console.log("Network binding: localhost only");
});

async function shutdown() {
  console.log("Shutting down MAHFAL MCP HTTP...");

  clearInterval(cleanupTimer);

  for (const [id, session] of sessions) {
    try {
      await session.transport.close();
      await session.server.close();
    } catch (error) {
      console.error("Session shutdown failed:", error);
    } finally {
      sessions.delete(id);
    }
  }

  httpServer.close(() => process.exit(0));
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
