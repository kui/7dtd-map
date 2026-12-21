import process from "node:process";
import * as path from "node:path";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

export function projectRoot(...pathList: string[]): string {
  const dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.join(dirname, "..", "..", ...pathList);
}

export function publishDir(...pathList: string[]): string {
  return projectRoot("public", ...pathList);
}

/**
 * Resolves a project-relative path under `tools/vanilla`. Must stay a
 * static project-relative path because the build tasks express it as a
 * glob in the `sources` of `mise.toml`.
 */
export function vanillaDir(...pathList: string[]): string {
  return projectRoot("tools", "vanilla", ...pathList);
}

/**
 * Returns the sorted absolute paths of regular files under `root` that
 * match `pattern`. Directories and symlinks are excluded.
 */
export async function globFiles(
  root: string,
  pattern: string,
): Promise<string[]> {
  const entries = await Array.fromAsync(
    fs.promises.glob(pattern, { cwd: root, withFileTypes: true }),
  );
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.resolve(root, e.parentPath, e.name))
    .toSorted();
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isStringMap(v: unknown): v is Record<string, string> {
  return isRecord(v) && Object.values(v).every((e) => typeof e === "string");
}

export function isErrnoException(e: unknown): e is NodeJS.ErrnoException {
  return isRecord(e) && typeof e["code"] === "string";
}

export function requireNonnull<T>(
  a: T | null | undefined,
  message = () => "Unexpected error",
): T {
  if (a === null || a === undefined) throw Error(message());
  return a;
}

export function handleMain(main: Promise<number>): void {
  void main
    .catch((e: unknown) => {
      console.error(e);
      return 1;
    })
    .then((exitCode) => {
      process.exit(exitCode);
    });
}

export async function writeJsonFile(
  file: string,
  json: unknown,
  options: { compact?: boolean } = {},
) {
  const body = options.compact
    ? compactStringify(json)
    : JSON.stringify(json, null, "\t");
  await fs.promises.writeFile(file, body);
  console.log("Write %s", file);
}

/**
 * Serializes JSON one entry per line so diffs stay per-entry, without
 * indentation or spaces. Arrays of primitives stay on a single line.
 */
function compactStringify(value: unknown): string {
  if (isJsonPrimitive(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    if (value.every(isJsonPrimitive)) {
      return `[${value.map((v) => JSON.stringify(v)).join(",")}]`;
    }
    const items = value.map((v) => compactStringify(v));
    return `[\n${items.join(",\n")}\n]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const items = entries.map(
      ([k, v]) => `${JSON.stringify(k)}:${compactStringify(v)}`,
    );
    return `{\n${items.join(",\n")}\n}`;
  }
  throw Error(`Unsupported JSON value: ${String(value)}`);
}

function isJsonPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

export function program() {
  return path.basename(
    requireNonnull(
      process.argv[1],
      () => `Unexpected process.argv: ${process.argv.join(" ")}`,
    ),
  );
}

export function buildSetMapByEntries<K, V>(
  entries: Iterable<[K, V]>,
): Map<K, Set<V>> {
  const map = new Map<K, Set<V>>();
  for (const [k, v] of entries) {
    const set = map.get(k) ?? new Set<V>();
    set.add(v);
    map.set(k, set);
  }
  return map;
}

export function buildArrayMapByEntries<K, V>(
  entries: Iterable<[K, V]>,
): Map<K, V[]> {
  const map = new Map<K, V[]>();
  for (const [k, v] of entries) {
    const array = map.get(k) ?? [];
    array.push(v);
    map.set(k, array);
  }
  return map;
}

/**
 * Normalize a value that may be a single item, an array, or undefined into an
 * array. Used when parsing XML where a single child element is returned as an
 * object instead of an array.
 */
export function toArray<T>(value: T | T[] | undefined): T[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

/**
 * Run async tasks with a limit on the number of concurrently running tasks.
 */
export async function throttleAll<T>(
  tasks: (() => Promise<T>)[],
  maxConcurrency: number,
): Promise<T[]> {
  const results: T[] = [];
  let index = 0;

  async function worker(): Promise<void> {
    while (true) {
      const currentIndex = index++;
      if (currentIndex >= tasks.length) break;
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      results[currentIndex] = await tasks[currentIndex]!();
    }
  }

  await Promise.all(Array.from({ length: maxConcurrency }, () => worker()));
  return results;
}
