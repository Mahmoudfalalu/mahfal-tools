# MAHFAL Tools Termux Agent Bridge — Job Store

This module is the first isolated building block of the Termux Agent Bridge.

## Runtime

- Node.js 22.5.0 or newer with the built-in `node:sqlite` module.
- The current Termux development environment uses Node.js 24.
- No native npm database dependency is required.
- Node may print an experimental-feature warning for `node:sqlite`.

## Storage

By default, the queue database is stored at:

`~/.mahfal-tools/agent-bridge.sqlite`

Override the location with `MAHFAL_AGENT_DB`. The module creates the parent directory with owner-only permissions and applies mode `0600` to the database file. SQLite foreign keys and WAL mode are enabled.

The queue uses renewable worker leases (default 60 seconds, configurable from 5 seconds to 1 hour). A worker can heartbeat its lease; expired running jobs can be safely returned to the queue after a process crash. Existing queue databases are upgraded with the lease and result columns when opened.

The database contains:
- `agent_jobs`: durable job state, JSON payload, and bounded JSON result.
- `agent_approvals`: approval requests and decisions.
- `agent_audit`: append-only lifecycle events.

Payloads are limited to 64 KiB; approval details are limited to 8 KiB. Job kinds and workspace names are allowlisted.

## Job lifecycle

`queued → running → completed`

A job can instead enter `awaiting_approval`. An approved request returns it to `queued`; a rejected request changes it to `cancelled`. Queued or approval-waiting jobs can be cancelled. Only running jobs can be completed or failed.

## Approval boundary

The supported approval action identifiers are:
- `git_push`
- `git_merge`
- `deploy`
- `delete`
- `secret_change`
- `outside_workspace`

This module records approval decisions only. It does not perform any of these operations, execute shell commands, edit files, or start a worker. A future executor must explicitly check the recorded approval for the exact job and action before performing a protected operation.

## Fixed-operation dispatcher

`dispatcher.ts` provides the reviewed execution boundary for claimed jobs:
- `inspect`: reads one permitted text file using the existing secure file-read handler.
- `edit`: creates or replaces one permitted text file, with path checks, symlink rejection, a 128 KiB limit, and atomic file replacement.
- `test`: runs either the complete test suite or the fixed Agent Bridge test file.
- `build`: runs the fixed `npm run build` script.
- `diagnose`: lists permitted workspace entries and reads Git status.

The dispatcher accepts only exact payload shapes. It never reads a command or executable name from a job payload and never invokes a shell. Test/build jobs are restricted to the `mahfal-tools` workspace. The dispatcher itself does not poll the queue. `worker.ts` supplies a single-process polling loop that claims jobs, renews leases while operations run, persists bounded results, and marks nonzero test/build exits or dispatch exceptions as failed. It recovers expired leases and keeps polling after transient store errors. Call `start()` to run and `stop()` for graceful shutdown. The worker does not add unrestricted shell access or perform protected Git/deployment actions.

## Foreground local service controls

The local service wrapper runs in the foreground and is compatible with a supervisor such as Termux:runit. It does not daemonize, open a network listener, or configure Android boot startup.

Run commands from the repository root:

```bash
npm run agent:bridge -- run
npm run agent:bridge -- status
npm run agent:bridge -- stop
```

`run` (also accepted as `start`) is the foreground process. `stop` sends SIGTERM; the worker finishes its current fixed operation before exiting. `status` reports the PID recorded in the private lock file. A stale lock is reported for inspection; starting a new worker safely replaces a lock whose PID is no longer alive. The lock defaults to `~/.mahfal-tools/agent-bridge.worker.pid`; override it with `MAHFAL_AGENT_PID`. The database path remains configurable with `MAHFAL_AGENT_DB`.

For runit, the service's `run` script should execute `npm run agent:bridge -- run` in the repository directory. Do not start a second copy manually while runit is supervising it.

## Remote relay worker

The optional remote worker polls the hosted MAHFAL Agent Relay over outbound HTTPS. It does not open an inbound listener or connect directly to the relay database. It uses the same fixed dispatcher and workspace/job allowlists as the local worker.

Configure these variables in the private env file used by the npm script:
- `MAHFAL_AGENT_RELAY_URL`
- `MAHFAL_AGENT_RELAY_API_KEY`
- `MAHFAL_AGENT_RELAY_WORKER_TOKEN`

Remote jobs are authorized by the hosted Supabase registry, not by the local SQLite DeviceRegistry. The PocketAgent client must pair a device, register one of the fixed workspaces, grant the intended agent its required scopes, and pass the device token only through the `x-mahfal-device-token` header when submitting a job. The relay derives ownership metadata and the worker revalidates the hosted grant and active lease immediately before dispatch. Device tokens are never placed in job payloads.

Do not commit the env file or put credentials in job payloads, logs, or diagnostics. Start the worker with:

```bash
npm run agent:bridge:remote
```

The remote worker writes a private, atomically replaced diagnostics file at `~/.mahfal-tools/agent-bridge-remote.status.json` (mode `0600`). Override its path with `MAHFAL_AGENT_REMOTE_STATUS`. The file contains process/connection state, poll and heartbeat timestamps, sanitized recent errors, consecutive and total failure counts, processed-job count, and the last job outcome, completion time, and error. A job can fail while relay polling remains connected; the status command reports that outcome separately and exits nonzero for a failed or lease-lost last job. A later successful heartbeat clears the previous heartbeat error. It does not store relay credentials or job payloads.

Query the worker from another Termux process:

```bash
npm run agent:bridge:remote -- status
```

The status command verifies the recorded PID against the running remote CLI process and reports stale or degraded state with a nonzero exit code. A missing or invalid diagnostics file is reported rather than treated as healthy. The status file is operational metadata, not an authorization mechanism; do not use it to grant access or approve jobs.

## Important safety note

The job payload is data, not a shell command. Do not pass it to `exec`, `spawn`, or an unrestricted command runner. The worker must use fixed operation handlers, validate each payload, and apply workspace path restrictions before file access. Sensitive actions such as Git push/merge, deployment, deletion, secret changes, or operations outside an approved workspace remain behind explicit approval gates.

## Local verification

```bash
npm test -- tests/agent-bridge-remote-worker.test.ts tests/agent-bridge-remote-observability.test.ts tests/agent-bridge-remote-client.test.ts tests/agent-bridge-pocketagent-client.test.ts
npm run build
```
