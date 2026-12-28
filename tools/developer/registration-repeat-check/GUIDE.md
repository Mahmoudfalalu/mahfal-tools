# registration-repeat-check

Detects repeated tool names in a proposed registration list.

## Input

- `names`: Array of up to 500 tool names.
- Names must use lowercase letters, numbers, and single hyphens.
- Additional input properties are not accepted.

## Output

- `total_names`: Number of supplied names.
- `unique_names`: Number of distinct names.
- `duplicate_count`: Number of names appearing more than once.
- `has_duplicates`: Whether any duplicates were found.
- `duplicate_names`: Sorted list of duplicate names and occurrence counts.

## Security

- Read-only operation.
- Does not access or modify registry files.
- Does not register or unregister tools.
- Does not execute supplied names.
- Maximum input size: 500 names.

## Tests

Run:

`npx vitest run tests/registration-repeat-check.test.ts`
