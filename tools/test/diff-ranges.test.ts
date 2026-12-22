import { expect, it } from "vitest";
import { parseDiffRanges } from "../lib/diff-ranges.ts";

it("returns the new-side range of every hunk that adds lines", () => {
  const diff = `diff --git a/lib/a.ts b/lib/a.ts
--- a/lib/a.ts
+++ b/lib/a.ts
@@ -3 +3 @@ function a() {
-old
+new
@@ -7,2 +6,0 @@
-x
-y
@@ -10,0 +8,3 @@
+x
+y
+z
diff --git a/lib/b.ts b/lib/b.ts
new file mode 100644
--- /dev/null
+++ b/lib/b.ts
@@ -0,0 +1,2 @@
+x
+y
diff --git a/lib/c.ts b/lib/c.ts
deleted file mode 100644
--- a/lib/c.ts
+++ /dev/null
@@ -1 +0,0 @@
-x
`;
  expect(parseDiffRanges(diff)).toEqual([
    "lib/a.ts:3-3",
    "lib/a.ts:8-10",
    "lib/b.ts:1-2",
  ]);
});

it("returns nothing for an empty diff", () => {
  expect(parseDiffRanges("")).toEqual([]);
});

it("throws when changed lines have no file name", () => {
  expect(() => parseDiffRanges("@@ -1 +1 @@\n-x\n+y\n")).toThrow(
    "Changed lines without a file name",
  );
});
