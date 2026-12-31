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

The local SQLite Agent Bridge remains independent. Local-only jobs use the local SQLite DeviceRegistry; hosted relay jobs use the Supabase authorization registry. The two registries share the same scope and fixed-workspace policy but are not implicitly synchronized. The remote worker is a separate process and polls outbound HTTPS requests.

## Security boundaries

- PocketAgent and Termux use different bearer credentials.
- Only SHA-256 credential hashes are stored in PostgreSQL.
- The Edge Function uses the server-side Supabase key; it is never shipped to PocketAgent or Termux.
- The public Supabase publishable/anon key is an application identifier, not a relay credential.
- The device, workspace, grant, and pairing registry tables have RLS enabled without client policies. Direct table access is denied to `anon` and `authenticated`; credential and queue data are accessed through the Edge Function's server-side service client.
- Ownership checks, authorization changes, and lease-sensitive job lifecycle transitions use restricted `service_role` RPCs; ordinary authenticated reads and job enqueue operations are performed by the server-side Edge Function.
- Jobs are limited to inspect, edit, test, build, and diagnose in the two approved workspaces.
- The worker reuses the existing fixed dispatcher. Payloads are never treated as shell commands.
- Hosted job submission requires the PocketAgent credential plus a separate device token in `x-mahfal-device-token`, and an `agent_id`.
- Supabase hashes device tokens, verifies the owner, active device, registered workspace, and agent scope, then derives `device_id`, `agent_id`, and `registry_workspace_id` server-side. Caller-supplied ownership identifiers are never trusted.
- The Edge Function revalidates current hosted device/workspace/grant state after claim and before returning a device-backed job to the worker. Revoked or invalid jobs are failed closed.
- Immediately before dispatch, the remote worker calls `POST /worker/authorize`; the Edge Function checks the current hosted device, workspace, agent grant, and active worker lease. The remote worker does not rely on or require the local SQLite registry for hosted jobs.
- Device tokens are never stored in relay jobs or sent to the worker.
- Authorization validation locks device, owner credential, workspace, and grant rows in a fixed order. Workspace registration/reactivation and revocation use matching transactional RPCs to avoid lock-order inversion.
- Pairing challenge consumption and device insertion run in one database transaction; a failed insert does not burn the challenge.
- Lease loss aborts the npm command's isolated process group on POSIX and terminates the process tree on Windows; remaining group descendants are cleaned up when the command exits.
- Leases prevent a stale worker from completing a job after its lease expires.
- Payloads and results are limited to 64 KiB; approval details to 8 KiB.
- Best-effort per-function-instance rate limits: 60 requests/minute for PocketAgent and 180 requests/minute for the worker. These are abuse controls, not a globally coordinated quota.
- Destructive actions remain approval-gated. A pending approval pauses the job until PocketAgent approves or rejects it.

## Hosted database migration

`supabase/migrations/20261231090620_hosted_device_authorization.sql` creates hosted device, workspace, grant, and pairing tables; adds nullable ownership fields to the queue for legacy compatibility; and installs service-role-only authorization/revalidation RPCs. `supabase/migrations/20261231090729_bind_job_owner_during_revalidation.sql` binds revalidation to the active owner credential and worker lease. Both were applied to the connected project before this PR's latest security-review changes. The newer authorization heartbeat/completion and transactional device-lifecycle RPCs in `20261231121500_authorized_relay_job_heartbeat.sql` and `20261231133000_authorized_relay_job_completion.sql`, plus `20261231150000_transactional_agent_grant_lifecycle.sql`, are pending and must be applied before deploying the matching Edge Function. The grant-lifecycle migration installs `grant_relay_agent_access` and `revoke_relay_agent_access`, which the Edge Function uses for serialized agent-grant creation and revocation.

## Edge Function

Base URL:

`https://<project-ref>.supabase.co/functions/v1/agent-relay`

Health:

`GET /health`

PocketAgent routes:

- `POST /devices/pairing-requests` — create a 10-minute, single-use pairing challenge; body `{"label":"Termux device"}`.
- `POST /devices/pair` — consume a challenge; body `{"challenge":"..."}`. Returns a device token once; store it in the device's private secret store.
- `GET /devices` — list owned devices without exposing token hashes.
- `POST /devices/:id/workspaces` — register `mahfal-tools` or `mahfal-ai`.
- `POST /devices/:id/grants` — grant an `agent_id` a set of `read`, `diagnose`, `write`, `test`, or `build` scopes for a registered workspace.
- `POST /devices/:id/workspaces/:workspaceId/revoke`, `POST /devices/:id/grants/:grantId/revoke`, and `POST /devices/:id/revoke` — revoke access.
- `POST /jobs` — enqueue a fixed job kind and workspace. Requires `x-mahfal-device-token` and JSON `agent_id`; ownership metadata is derived server-side.
- `GET /jobs?limit=20` — list jobs created by this PocketAgent credential.
- `GET /jobs/:id` — read the job and its approvals.
- `POST /approvals/:approvalId/decision` — body `{"decision":"approved"}` or `{"decision":"rejected"}`.

Worker routes:

- `POST /worker/claim`
- `POST /worker/authorize` — body `{"job_id":"..."}`; revalidate current device, workspace, agent grant, and active worker lease before dispatch.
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
