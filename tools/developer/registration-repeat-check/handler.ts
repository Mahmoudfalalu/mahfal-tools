interface Input {
  names: string[];
}

export function handle(raw: unknown) {
  const input = raw as Input;

  if (
    !input ||
    typeof input !== "object" ||
    !Array.isArray(input.names) ||
    input.names.length > 500 ||
    !input.names.every(
      name =>
        typeof name === "string" &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
    )
  ) {
    throw new Error(
      "Invalid input: names must contain at most 500 valid tool names."
    );
  }

  const counts = new Map<string, number>();

  for (const name of input.names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  const duplicate_names = [...counts.entries()]
    .filter(([, occurrences]) => occurrences > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, occurrences]) => ({ name, occurrences }));

  return {
    total_names: input.names.length,
    unique_names: counts.size,
    duplicate_count: duplicate_names.length,
    has_duplicates: duplicate_names.length > 0,
    duplicate_names
  };
}
