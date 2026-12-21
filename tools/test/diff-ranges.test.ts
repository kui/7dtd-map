import { describe, expect, it } from "vitest";
import { parseDiffRanges } from "../lib/diff-ranges.ts";

function diff(...lines: string[]): string {
  return lines.join("\n") + "\n";
}

describe("parseDiffRanges", () => {
  it("returns the new-side range of every hunk in every file", () => {
    expect(
      parseDiffRanges(
        diff(
          "diff --git a/lib/a.ts b/lib/a.ts",
          "--- a/lib/a.ts",
          "+++ b/lib/a.ts",
          "@@ -3 +3 @@ function a() {",
          "-old",
          "+new",
          "@@ -10,0 +11,3 @@",
          "+x",
          "+y",
          "+z",
          "diff --git a/lib/b.ts b/lib/b.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/lib/b.ts",
          "@@ -0,0 +1,2 @@",
          "+x",
          "+y",
        ),
      ),
    ).toEqual(["lib/a.ts:3-3", "lib/a.ts:11-13", "lib/b.ts:1-2"]);
  });

  it("skips deleted lines and deleted files", () => {
    expect(
      parseDiffRanges(
        diff(
          "--- a/lib/a.ts",
          "+++ b/lib/a.ts",
          "@@ -3,2 +2,0 @@",
          "-x",
          "-y",
          "--- a/lib/b.ts",
          "+++ /dev/null",
          "@@ -1 +0,0 @@",
          "-x",
        ),
      ),
    ).toEqual([]);
  });

  it("does not read changed lines as headers", () => {
    expect(
      parseDiffRanges(
        diff(
          "--- a/lib/a.ts",
          "+++ b/lib/a.ts",
          "@@ -1 +1 @@",
          "--- counter;",
          "+++ counter;",
          "\\ No newline at end of file",
          "@@ -5 +5 @@",
          "-x",
          "+y",
        ),
      ),
    ).toEqual(["lib/a.ts:1-1", "lib/a.ts:5-5"]);
  });

  it("reads hunks of ten or more lines to their end", () => {
    const removed = Array.from({ length: 12 }, () => "--- counter;");
    const added = Array.from({ length: 11 }, () => "+++ counter;");
    expect(
      parseDiffRanges(
        diff(
          "--- a/lib/a.ts",
          "+++ b/lib/a.ts",
          "@@ -20,12 +20,11 @@",
          ...removed,
          ...added,
          "@@ -40 +39 @@",
          "-x",
          "+y",
        ),
      ),
    ).toEqual(["lib/a.ts:20-30", "lib/a.ts:39-39"]);
  });

  it("does not count the no-newline marker as a changed line", () => {
    expect(
      parseDiffRanges(
        diff(
          "--- a/lib/a.ts",
          "+++ b/lib/a.ts",
          "@@ -1 +1 @@",
          "-x",
          "\\ No newline at end of file",
          "+++ counter;",
        ),
      ),
    ).toEqual(["lib/a.ts:1-1"]);
  });

  it("returns nothing for an empty diff", () => {
    expect(parseDiffRanges("")).toEqual([]);
  });

  it("throws on unknown headers", () => {
    expect(() => parseDiffRanges("+++ lib/a.ts\n")).toThrow(
      "Unexpected file header: +++ lib/a.ts",
    );
    expect(() => parseDiffRanges("@@@ -1 -1 +1 @@@\n")).toThrow(
      "Unexpected hunk header",
    );
    expect(() => parseDiffRanges("@@ -1 +1 @@\n")).toThrow(
      "Hunk without a new file",
    );
  });
});
