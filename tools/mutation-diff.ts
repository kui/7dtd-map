import { execFile, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import process from "node:process";
import { promisify } from "node:util";
import { parseDiffRanges } from "./lib/diff-ranges.ts";
import { handleMain, program, projectRoot } from "./lib/utils.ts";

const usage = `${program()} [base ref]
Run mutation tests on the lines changed since the merge base with the base ref (default: origin/master).`;

async function main() {
  const [base = "origin/master", ...rest] = process.argv.slice(2);
  if (rest.length > 0 || base.startsWith("-")) {
    console.error(usage);
    return 1;
  }

  const ranges = parseDiffRanges(await diffSince(base));
  if (ranges.length === 0) {
    console.log(`No lines to mutate since ${base}`);
    return 0;
  }

  const { status, error } = spawnSync(
    process.execPath,
    [
      projectRoot("node_modules/@stryker-mutator/core/bin/stryker.js"),
      "run",
      "--mutate",
      ranges.join(","),
    ],
    { cwd: projectRoot(), stdio: "inherit" },
  );
  if (error) throw error;
  return status ?? 1;
}

async function git(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)("git", args, {
    cwd: projectRoot(),
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
}

async function diffSince(base: string): Promise<string> {
  const mergeBase = (await git("merge-base", base, "HEAD")).trim();
  return git(
    "-c",
    "core.quotePath=false",
    "diff",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    mergeBase,
    "--",
    ...mutateGlobs().map((glob) => `:(glob)${glob}`),
  );
}

function mutateGlobs(): string[] {
  const file = projectRoot("stryker.config.json");
  const config: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (
    typeof config === "object" &&
    config !== null &&
    "mutate" in config &&
    Array.isArray(config.mutate) &&
    config.mutate.length > 0 &&
    config.mutate.every((glob) => typeof glob === "string")
  ) {
    return config.mutate;
  }
  throw Error(`"mutate" must be a non-empty array of strings: ${file}`);
}

handleMain(main());
