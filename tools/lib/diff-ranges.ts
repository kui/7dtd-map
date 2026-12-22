import parseDiff from "parse-diff";

/**
 * Converts `git diff --unified=0` output into Stryker `--mutate` patterns
 * (`file:startLine-endLine`) that cover the added and changed lines.
 */
export function parseDiffRanges(diff: string): string[] {
  return parseDiff(diff).flatMap(({ to, chunks }) =>
    chunks
      .filter(({ newLines }) => newLines > 0)
      .map(({ newStart, newLines }) => {
        if (to === undefined) throw Error("Changed lines without a file name");
        return `${to}:${newStart}-${newStart + newLines - 1}`;
      }),
  );
}
