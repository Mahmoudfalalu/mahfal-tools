# Device Bridge registry foundation

This change introduces the first reusable identity and authorization layer for MAHFAL Device Bridge.

## What is implemented

- Device pairing requests use cryptographically random, single-use codes.
- Pairing codes are stored as SHA-256 hashes and expire after a bounded interval.
- Pairing creates a device identity and a random bearer token. Only the token hash is stored; the plaintext token is returned once.
- Device authentication checks the token hash with a constant-time comparison and updates `last_seen_at`.
- Device revocation disables authentication and revokes its registered workspaces and agent grants in one SQLite transaction.
- Pairing, authentication state updates, workspace registration/revocation, and agent grant creation use immediate transactions to avoid partial state changes.
- Workspaces are registered against an active device, with absolute directory roots canonicalized through `realpath`.
- Agents receive explicit per-workspace scopes: `read`, `write`, `test`, `build`, and `diagnose`.
- Grants can be revoked independently. Device/workspace revocation makes authorization checks fail.

The registry shares the existing SQLite database path configured by `MAHFAL_AGENT_DB`. The database file is restricted to owner read/write permissions (0600), and an existing database symlink or non-file path is rejected. The default state directory is created with owner-only permissions (0700); when overriding `MAHFAL_AGENT_DB`, keep its parent directory private as well. Existing job, approval, and audit tables are not modified.

## Security boundaries

- Never log, commit, or persist a plaintext pairing code or device token.
- A pairing code should be displayed only to the person pairing the device and consumed once.
- Store a device token in the platform's secure credential store where available.
- A device pairing does not grant every agent access to every workspace.
- A workspace grant is metadata authorization, not permission to execute arbitrary commands.
- Callers must authorize the agent and required scope for each operation, then pass the request through the fixed-operation dispatcher.
- The dispatcher must continue to reject arbitrary shell commands and validate every workspace-relative path.
- Sensitive actions such as Git push, merge, deployment, deletion, and secret changes remain behind separate explicit approval checks.

## Current integration status

This is a foundational library and its isolated tests. It is not yet wired into the existing job store, remote relay payloads, REST API, or MCP server. The current job store still uses the original fixed workspace union, and the dispatcher still resolves the two original local workspaces. Those integrations are intentionally separate follow-up steps so existing jobs and the working Termux service are not silently migrated.

## Verification

Run on a supported Node.js runtime (22.5+):

```bash
npx vitest run tests/agent-bridge-device-registry.test.ts
npm run build
```

The test suite covers one-time pairing, expiry, authentication, revocation, workspace path validation, and per-agent scope enforcement.
