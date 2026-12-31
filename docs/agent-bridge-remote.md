# MAHFAL Agent Bridge — Remote Relay

The remote relay connects PocketAgent to a Termux worker without exposing an Android listener or sharing the local SQLite database.

## Architecture

```
PocketAgent
   | HTTPS + PocketAgent credential
   v
Supabase Edge Function: agent-relay
   |
   +---- PostgreSQL queue, approvals, audit
   |
   ^ HTTPS + worker credential
   |
Termux remote worker
   |
   +---- existing fixed dispatchAgentJob()
   +---- existing workspace allowlist
```

The local SQLite Agent Bridge remains independent and unchanged. The remote worker is a separate process and polls outbound HTTPS requests.

## Security boundaries

- PocketAgent and Termux use different bearer credentials.
- Only SHA-256 credential hashes are stored in PostgreSQL.
- The Edge Function uses the server-side Supabase key; it is never shipped to PocketAgent or Termux.
- The public Supabase publishable/anon key is an application identifier, not a relay credential.
- Every exposed table has RLS enabled and direct access revoked from `anon` and `authenticated`.
- Database queue operations run through restricted service-role RPCs.
- Jobs are limited to inspect, edit, test, build, and diagnose in the two approved workspaces.
- The worker reuses the existing fixed dispatcher. Payloads are never treated as shell commands.
- Every remote job must include `device_id`, `agent_id`, and `registry_workspace_id`; the Termux worker checks all three against its local DeviceRegistry before dispatch and fails closed if metadata is absent, partial, revoked, or out of scope.
- The PocketAgent relay must persist and return those three ownership fields unchanged on `/worker/claim`. Existing relay deployments that omit them are intentionally incompatible until their queue schema and Edge Function are updated.
- The remote worker opens the same local `MAHFAL_AGENT_DB` used by the local API and worker. Device tokens are not sent to or stored by the remote relay.
- Leases prevent a stale worker from completing a job after its lease expires.
- Payloads and results are limited to 64 KiB; approval details to 8 KiB.
- Best-effort per-function-instance rate limits: 60 requests/minute for PocketAgent and 180 requests/minute for the worker. These are abuse controls, not a globally coordinated quota.
- Destructive actions remain approval-gated. A pending approval pauses the job until PocketAgent approves or rejects it.

## Edge Function

Base URL:

`https://<project-ref>.supabase.co/functions/v1/agent-relay`

Health:

`GET /health`

PocketAgent routes:

- `POST /jobs` — enqueue a fixed job kind and workspace. Include `device_id`, `agent_id`, and `registry_workspace_id` in the JSON body.
- `GET /jobs?limit=20` — list jobs created by this PocketAgent credential.
- `GET /jobs/:id` — read the job and its approvals.
- `POST /approvals/:approvalId/decision` — body `{"decision":"approved"}` or `{"decision":"rejected"}`.

Worker routes:

- `POST /worker/claim`
- `POST /worker/heartbeat` — body `{"job_id":"..." }`
- `POST /worker/complete` — body `{"job_id":"...","result":{...}}`
- `POST /worker/fail` — body `{"job_id":"...","error":"...","result":{...}}`
- `POST /worker/approval` — request an approval for an allowlisted action.

All authenticated routes require the Supabase publishable/anon key in `apikey` and the role-specific relay token in `Authorization: Bearer`.

## Termux worker configuration

Set these environment variables in a private local environment file; never commit it:

- `MAHFAL_AGENT_RELAY_URL` — project URL, without the function path.
- `MAHFAL_AGENT_RELAY_API_KEY` — Supabase publishable or legacy anon key.
- `MAHFAL_AGENT_RELAY_WORKER_TOKEN` — worker-only relay credential.
- `MAHFAL_AGENT_DB` — optional shared SQLite path for the local API/device registry and remote worker; use the same path as the local Agent Bridge.

Start with:

`npm run agent:bridge:remote`

The default poll interval is 5 seconds and the lease heartbeat interval is 20 seconds. The worker has no inbound listener.

## PocketAgent integration

Use `PocketAgentRelayClient` from `packages/agent-bridge/pocketagent-client.ts`. Configure the same project URL and public API key, but use only the PocketAgent-specific relay token.

## Free-tier operating policy

This implementation uses the existing Supabase Free project. It does not create paid compute, storage, or hosting resources. Free-tier quotas still apply; if a quota or service limit is reached, stop relay activity and review usage rather than upgrading automatically.

## Termux background service

Create a private environment file at `$HOME/.config/mahfal-tools/agent-relay.env` with the three worker variables above. Set its permissions to `0600`.

For an initial manual test:

```sh
cd "$HOME/mahfal-tools"
node --env-file="$HOME/.config/mahfal-tools/agent-relay.env" --import tsx packages/agent-bridge/remote-cli.ts
```

After confirming it polls successfully, create a separate Termux:runit service named `mahfal-agent-bridge-remote`. Its `run` script should load the same env file with Node's `--env-file` option and execute `packages/agent-bridge/remote-cli.ts`. Keep it separate from the existing local `mahfal-agent-bridge` service so either queue can be restarted independently. Do not place bearer tokens in the service script or in Git.
