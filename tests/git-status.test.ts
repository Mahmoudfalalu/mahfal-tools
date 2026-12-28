import { describe, expect, it } from "vitest";
import {
  parseStatus,
  limitStatus
} from "../tools/developer/git-status/handler.js";

describe("Git status parser", () => {
  it("detects modified files", () => {
    const result = parseStatus(" M app.ts\0");

    expect(result.modified).toEqual(["app.ts"]);
  });

  it("detects added files", () => {
    const result = parseStatus("A  new.ts\0");

    expect(result.added).toEqual(["new.ts"]);
  });

  it("detects deleted files", () => {
    const result = parseStatus(" D old.ts\0");

    expect(result.deleted).toEqual(["old.ts"]);
  });

  it("detects untracked files", () => {
    const result = parseStatus("?? draft.ts\0");

    expect(result.untracked).toEqual(["draft.ts"]);
  });

  it("preserves filenames containing spaces", () => {
    const result = parseStatus(" M my project file.ts\0");

    expect(result.modified).toEqual(["my project file.ts"]);
  });

  it("detects renamed files using Git NUL format", () => {
    const result = parseStatus(
      "R  new-name.ts\0old-name.ts\0"
    );

    expect(result.renamed).toEqual([
      "old-name.ts -> new-name.ts"
    ]);
  });

  it("detects copied files", () => {
    const result = parseStatus(
      "C  copy.ts\0original.ts\0"
    );

    expect(result.renamed).toEqual([
      "original.ts -> copy.ts"
    ]);
  });

  it("handles multiple file changes", () => {
    const result = parseStatus(
      " M modified.ts\0" +
      "A  added.ts\0" +
      " D deleted.ts\0" +
      "?? untracked.ts\0"
    );

    expect(result.modified).toEqual(["modified.ts"]);
    expect(result.added).toEqual(["added.ts"]);
    expect(result.deleted).toEqual(["deleted.ts"]);
    expect(result.untracked).toEqual(["untracked.ts"]);
  });
});

describe("Git status output limits", () => {
  it("keeps output within 200 entries", () => {
    const status = {
      modified: Array.from({ length: 150 }, (_, i) => `m${i}.ts`),
      added: Array.from({ length: 100 }, (_, i) => `a${i}.ts`),
      deleted: [],
      untracked: [],
      renamed: []
    };

    const result = limitStatus(status);

    const total =
      result.modified.length +
      result.added.length +
      result.deleted.length +
      result.untracked.length +
      result.renamed.length;

    expect(total).toBe(200);
    expect(result.truncated).toBe(true);
  });

  it("does not mark small results as truncated", () => {
    const result = limitStatus({
      modified: ["app.ts"],
      added: [],
      deleted: [],
      untracked: [],
      renamed: []
    });

    expect(result.truncated).toBe(false);
    expect(result.modified).toEqual(["app.ts"]);
  });
});
