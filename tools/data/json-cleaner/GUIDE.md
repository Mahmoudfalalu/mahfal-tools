# JSON Cleaner

Validates JSON, pretty-prints it, minifies it, and optionally sorts object keys recursively.

## Input
- `data` (required string): JSON text, up to 1 MB.
- `operation`: `validate`, `pretty` (default), or `minify`.
- `sort_keys`: recursively sort object keys (default false).

## Output
- `valid`: whether input parsed as JSON.
- `operation`: selected operation.
- `result`: transformed JSON (empty for validate-only).
- `error`: included only when parsing fails.

This tool never calls an LLM or external service.
