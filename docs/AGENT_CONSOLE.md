# MAHFAL Agent Console

The Agent Console is a browser interface for the hosted Agent Relay. It uses the same Termux worker and relay as the ChatGPT MCP integration; it does not create a second worker or bypass device/workspace grants.

## Local development on Termux

Run the API and Vite frontend in separate Termux sessions.

Terminal 1:

```sh
cd "$HOME/mahfal-tools"
npm run dev:console
```

Terminal 2:

```sh
cd "$HOME/mahfal-tools"
npm run web:dev
```

Open `http://127.0.0.1:5173` on the same Android device, then open **Agent Console**.

The API command loads `.env` and `$HOME/.config/mahfal-tools/agent-relay.env`. It expects the existing owner-only credential files:

- `$HOME/.config/mahfal-tools/pocketagent-token`
- `$HOME/.config/mahfal-tools/device-token`

The credential directory and files must not be accessible by group or other users. Never paste these relay credentials into the browser.

## Browser authentication

The console asks for the existing `MAHFAL_API_TOKEN` configured in the local `.env`. The browser keeps this token in page memory only; it does not write it to localStorage, sessionStorage, cookies, or the URL. Reloading or disconnecting clears the token.

All console API routes require the bearer token. Relay and device credentials remain on the API host.

## Supported operations

- List authorized devices and recent jobs.
- Inspect a job and its result/approval records.
- Submit fixed `inspect`, `edit`, `diagnose`, `test`, and `build` jobs.
- Approve or reject a pending approval after reviewing it.

Job payloads are validated server-side. File paths must be relative and cannot target hidden or sensitive directories. Edit content is limited to 128 KB. Test and build operations are restricted to `mahfal-tools`.

The console currently uses the existing `chatgpt` relay agent identity because that is the identity already granted workspace scopes. The console does not create or broaden grants. If the relay rejects a job, verify the existing agent grant and worker state.

## Network safety

The API and Vite development server bind to loopback by default. Do not change either host to `0.0.0.0`, expose the Vite development server through a public tunnel, or publish the API directly. Remote access must be added through a separately reviewed HTTPS deployment/tunnel with strong access control. The browser bearer token must only be sent over HTTPS when used remotely.

This console is an initial local control surface, not yet a production internet-facing deployment.
