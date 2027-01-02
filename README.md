# MAHFAL Tools

An open-source, tool-first platform for deterministic utilities exposed through REST and MCP. The first example is a JSON cleaner/validator. Both interfaces call the same handler.

## Agent Console

See [docs/AGENT_CONSOLE.md](docs/AGENT_CONSOLE.md) for local Termux setup, authentication, supported operations, and network-safety requirements.

## Requirements
- Node.js 20+
- npm 10+

## Run locally
```bash
npm install
npm run dev
```
Health: GET http://localhost:8787/health

Example:
```bash
curl -X POST http://localhost:8787/api/tools/json-cleaner -H 'content-type: application/json' -d '{"data":"{\"z\":1,\"a\":2}","operation":"pretty","sort_keys":true}'
```

MCP stdio server:
```bash
npm run dev:mcp
```

Create a tool:
```bash
npm run scaffold -- --name url-metadata --category web --description "Extract safe webpage metadata"
```
Then register it in packages/core/registry.ts. The explicit allowlist prevents untrusted dynamic imports.

## Architecture and safety
- manifest.json is the contract: metadata, JSON Schema input/output, mode, timeout.
- Ajv validates input and output; the shared runner enforces timeouts and normalizes errors.
- Handlers contain deterministic logic and do not call an LLM.
- This starter does not yet include authentication, rate limiting, persistent run logs, queues, tenant isolation, or hardened sandboxing. Add these before public production use.
- Never execute arbitrary user code in the API process. Heavy/untrusted tools need isolated containers/VMs, resource limits, and network egress controls.
- The JSON tool is synchronous; progress streaming is reserved for longer async jobs.
