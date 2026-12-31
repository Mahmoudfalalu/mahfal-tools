import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getTool, listTools } from "./registry.js";
import { runTool } from "./runner.js";
import { jsonSchemaToZodObject } from "./schema-converter.js";
import { registerAgentRelayTools } from "../agent-bridge/mcp-tools.js";

function formatToolTitle(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function registerMahfalTools(server: McpServer): void {
  for (const registeredTool of listTools()) {
    const tool = getTool(registeredTool.name);

    if (!tool) {
      throw new Error(
        `Tool "${registeredTool.name}" is listed but has no implementation.`
      );
    }

    const inputSchema = jsonSchemaToZodObject(
      tool.manifest.input_schema
    );

    server.registerTool(
      tool.manifest.name,
      {
        title: formatToolTitle(tool.manifest.name),
        description: tool.manifest.description,
        inputSchema
      },
      async (args) => {
        const result = await runTool(tool, args);

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(result)
            }
          ],
          structuredContent: { ...result }
        };
      }
    );
  }

  registerAgentRelayTools(server);
}
