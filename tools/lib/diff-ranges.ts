/**
 * Converts `git diff --unified=0` output into Stryker `--mutate` patterns
 * (`file:startLine-endLine`) that cover the added and changed lines.
 */
export function parseDiffRanges(diff: string): string[] {
  const ranges: string[] = [];
  let file: string | null = null;
  let remaining = 0;
  for (const line of diff.split("\n")) {
    if (remaining > 0) {
      if (/^[+-]/.test(line)) remaining--;
      continue;
    }
    if (line.startsWith("+++ ")) {
      file = parseNewFile(line);
    } else if (line.startsWith("@@")) {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) throw Error(`Unexpected hunk header: ${line}`);
      const removed = Number(m[1] ?? 1);
      const start = Number(m[2]);
      const added = Number(m[3] ?? 1);
      remaining = removed + added;
      if (added === 0) continue;
      if (file === null) throw Error(`Hunk without a new file: ${line}`);
      ranges.push(`${file}:${start}-${start + added - 1}`);
    }
  }
  return ranges;
}

function parseNewFile(line: string): string | null {
  if (line === "+++ /dev/null") return null;
  const m = /^\+\+\+ b\/(.+)$/.exec(line);
  if (!m?.[1]) throw Error(`Unexpected file header: ${line}`);
  return m[1];
}
