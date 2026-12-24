# MAHFAL Tools

An open-source, tool-first platform for deterministic utilities exposed through REST and MCP. The first examples are a JSON cleaner/validator and a read-only CircleCI inspector. Both interfaces call the same registered handlers.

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

## MCP transports

Local stdio MCP:
```bash
npm run dev:mcp
```

Authenticated Streamable HTTP MCP:
```bash
cp .env.example .env
# Set CIRCLECI_API_TOKEN and generate MAHFAL_MCP_BEARER_TOKEN.
npm run dev:mcp:http
```

The HTTP MCP endpoint listens on `http://localhost:8788/mcp` by default. It requires `Authorization: Bearer <MAHFAL_MCP_BEARER_TOKEN>`. The REST `/api/tools/circleci-inspector` route is protected by the same bearer token. Before exposing either endpoint outside your device/network, put it behind HTTPS and keep both tokens in the hosting provider's secret manager. Never commit a real token or place it in a tool argument.

## CircleCI read-only integration

Set these environment variables in the MAHFAL Tools server:
- `CIRCLECI_API_TOKEN`: a CircleCI Personal API Token. It is sent only from the server to CircleCI.
- `CIRCLECI_PROJECT_SLUG`: defaults to `gh/Mahmoudfalalu/PocketLLM-Agent-`.
- `MAHFAL_MCP_BEARER_TOKEN`: a separate long random secret protecting the MCP endpoint.
- `MCP_PORT`: optional HTTP MCP port; defaults to `8788`.

The MCP tool `circleci-inspector` supports:
- `list_pipelines`: list project pipelines.
- `get_pipeline`: read one pipeline.
- `list_pipeline_workflows`: list workflows for a pipeline.
- `list_workflow_jobs`: list jobs for a workflow.
- `get_job`: inspect a job by its job ID.
- `get_tests`: retrieve test results and failure details by job number.
- `list_artifacts`: list a job's artifacts.
- `get_artifact`: download and return a text artifact (for example, a Gradle log or JUnit XML file) from an HTTPS CircleCI artifact host. Text downloads are capped at 2 MB.

## Export a diagnostic report from Termux

If you cannot connect ChatGPT to a custom MCP server, generate a local report and upload it into the conversation:

```bash
npm install
npm run circleci:report -- --pipeline-number 100
```

The script reads `CIRCLECI_API_TOKEN` and `CIRCLECI_PROJECT_SLUG` from `.env`, follows pagination, collects failed test messages/source traces, lists artifacts, and includes bounded text `.log`, `.txt`, `.xml`, and `.json` artifacts. It writes `reports/circleci-pipeline-100.md`. Upload that report here for analysis. The token stays on your device.

All CircleCI operations are GET-only. The integration cannot trigger, rerun, cancel, approve, or modify pipelines or jobs. API responses are capped at 5 MB. CircleCI rate limits are respected by returning a retryable error rather than automatically polling.

## Create a tool
```bash
npm run scaffold -- --name url-metadata --category web --description "Extract safe webpage metadata"
```
Then register it in packages/core/registry.ts. The explicit allowlist prevents untrusted dynamic imports.

## Architecture and safety
- manifest.json is the contract: metadata, JSON Schema input/output, mode, timeout.
- Ajv validates input and output; the shared runner enforces timeouts and normalizes errors.
- Handlers contain deterministic logic and do not call an LLM.
- CircleCI credentials are read from server environment variables and are never accepted as tool input or included in tool output.
- The HTTP MCP endpoint uses a separate bearer secret and constant-time token comparison.
- This starter does not yet include persistent run logs, queues, tenant isolation, or hardened sandboxing. Add these before public multi-user production use.
- Never execute arbitrary user code in the API process. Heavy/untrusted tools need isolated containers/VMs, resource limits, and network egress controls.
