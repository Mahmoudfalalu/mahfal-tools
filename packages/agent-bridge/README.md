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

The queue uses renewable worker leases (default 60 seconds, configurable from 5 seconds to 1 hour). A worker can heartbeat its lease; expired running jobs can be safely returned to the queue after a process crash. Existing queue databases are upgraded with the lease column when opened.\n\nThe database contains:\n- `agent_jobs`: durable job state and JSON payload.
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

## Important safety note

The job payload is data, not a shell command. Do not pass it to `exec`, `spawn`, or an unrestricted command runner. The future worker must use fixed operation handlers, validate each payload, and apply workspace path restrictions before file access.

## Local verification

```bash
npm test -- tests/agent-job-store.test.ts
npm run build
```
