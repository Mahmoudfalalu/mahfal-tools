# MAHFAL Tools

An open-source, tool-first platform for deterministic utilities exposed through REST and MCP. The first example is a JSON cleaner/validator. Both interfaces call the same handler.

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

## Temporary log sharing
The API supports temporary, read-only sharing of UTF-8 diagnostic logs. Uploads require the MAHFAL API bearer token, are limited to 5 MB, accept only `.txt`, `.log`, `.json`, `.xml` and `.csv`, and expire after 24 hours. Each share uses a 256-bit random capability ID. The upload response returns a `download_path`; append it to the public HTTPS tunnel origin if the API is exposed through a tunnel.

Example:
```bash
curl -sS -X POST "$MAHFAL_API_URL/api/log-shares" \
  -H "Authorization: Bearer $MAHFAL_API_TOKEN" \
  -H "Content-Type: application/octet-stream" \
  -H "X-File-Name: pipeline-100-failures.txt" \
  --data-binary @pipeline-100-failures.txt
```
Treat the returned share URL as a secret: anyone holding it can download the log until it expires. Remove credentials, API tokens, cookies and other secrets from logs before sharing. ZIP/binary uploads are deliberately rejected in this first version.

## Architecture and safety
- manifest.json is the contract: metadata, JSON Schema input/output, mode, timeout.
- Ajv validates input and output; the shared runner enforces timeouts and normalizes errors.
- Handlers contain deterministic logic and do not call an LLM.
- The API defaults to loopback and requires a server-side bearer token for API operations.
- Never execute arbitrary user code in the API process. Heavy/untrusted tools need isolated containers/VMs, resource limits, and network egress controls.
- The JSON tool is synchronous; progress streaming is reserved for longer async jobs.

MCP stdio server:
```bash
npm run dev:mcp
```

Create a tool:
```bash
npm run scaffold -- --name url-metadata --category web --description "Extract safe webpage metadata"
```
Then register it in packages/core/registry.ts. The explicit allowlist prevents untrusted dynamic imports.
