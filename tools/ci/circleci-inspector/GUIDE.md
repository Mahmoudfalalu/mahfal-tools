# CircleCI Inspector Setup

This integration is deliberately read-only. It uses CircleCI API v2 GET endpoints for project pipelines, pipeline details, workflows, workflow jobs, job details, test results and artifact metadata. Text artifacts can be fetched from CircleCI artifact hosts with a 2 MB response cap.

## 1. Create a CircleCI Personal API Token

1. Sign in at https://app.circleci.com/.
2. Open your Personal API Tokens settings.
3. Create a token with an expiry date.
4. Copy it once and keep it private.

CircleCI API v2 requires a Personal API Token; project tokens are not supported. The integration uses the recommended Bearer authorization header for API requests.

## 2. Configure MAHFAL Tools

Copy the example environment file:

```bash
cp .env.example .env
```

Set these values in the server environment (do not commit .env):

```dotenv
CIRCLECI_API_TOKEN=your_circleci_personal_api_token
CIRCLECI_PROJECT_SLUG=gh/Mahmoudfalalu/PocketLLM-Agent-
MAHFAL_MCP_BEARER_TOKEN=your_separate_long_random_secret
MCP_PORT=8788
```

Generate the MCP bearer secret on Termux/Linux:

```bash
openssl rand -hex 32
```

Use the generated value for MAHFAL_MCP_BEARER_TOKEN. This is not your CircleCI token; keep the two secrets separate.

## 3. Start the MCP endpoint

```bash
npm install
npm run dev:mcp:http
```

The endpoint is http://localhost:8788/mcp. Health check:

```bash
curl http://localhost:8788/health
```

A protected MCP request must include:

```http
Authorization: Bearer <MAHFAL_MCP_BEARER_TOKEN>
```

For remote ChatGPT access, deploy this service to a host that supports persistent Node.js processes and expose it through HTTPS. Store both secrets in the host's secret/environment settings, not in source control. Do not expose the endpoint over plain public HTTP.

## 4. Inspect a CircleCI pipeline

Use the MCP tool `circleci-inspector`:

1. `list_pipelines` with no project_slug if CIRCLECI_PROJECT_SLUG is configured.
2. Read the selected pipeline using `get_pipeline`.
3. Get its workflows using `list_pipeline_workflows`.
4. Get workflow jobs using `list_workflow_jobs`.
5. Use `get_job` with a job ID or `get_tests` with a job number.
6. Use `list_artifacts` with a job number to retrieve artifact paths and URLs.
7. Pass a returned CircleCI artifact URL to `get_artifact` to read a text log or JUnit XML artifact.

Paginated responses include `next_page_token`; pass that value as `page_token` to retrieve the next page.

## 5. Generate a report locally from Termux

When a direct ChatGPT custom MCP connection is unavailable, run:

```bash
npm install
npm run circleci:report -- --pipeline-number 100
```

The script uses the two CircleCI environment values from `.env`, retrieves all pages of pipeline/workflow/job/test/artifact metadata, and includes text log/XML artifacts under the configured size limits. It writes `reports/circleci-pipeline-100.md`. Upload that Markdown report to ChatGPT; the CircleCI token remains on your device.

## Security boundaries

- CircleCI token is never an MCP argument and is never returned to the caller.
- MCP HTTP access requires a separate bearer token, compared in constant time.
- The CircleCI API client only issues GET requests.
- Artifact downloads are restricted to HTTPS `*.circle-artifacts.com` hosts and redirects are rejected to prevent forwarding credentials to another host.
- Artifact text is capped at 2 MB; API JSON responses are capped at 5 MB.
- The endpoint does not trigger, rerun, cancel, approve, or modify CircleCI jobs or pipelines.
