import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerMahfalTools } from "../../../packages/core/mcp-registration.js";

const server = new McpServer({
  name: "mahfal-tools",
  version: "0.3.0"
});

registerMahfalTools(server);

await server.connect(new StdioServerTransport());
