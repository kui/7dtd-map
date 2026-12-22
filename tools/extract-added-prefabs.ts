import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import { readGameVersion } from "./lib/game-version.ts";
import {
  handleMain,
  isErrnoException,
  isStringMap,
  projectRoot,
  publishDir,
  requireNonnull,
  vanillaDir,
  writeJsonFile,
} from "./lib/utils.ts";

/**
 * `index.json` only tracks prefabs of the latest game version. There is
 * no tag-per-release history, and experimental versions add or remove
 * prefabs across many commits without ever bumping the version tag. So
 * each version's added set is computed as (names at its `ref`) minus
 * (names at the previous version's `ref`), not from a single tagged
 * snapshot.
 *
 * The last entry is the version the current data comes from, with its
 * `ref` at `"HEAD"`. When the game moves to another version, change that
 * `ref` to the last commit with the old version's data (its tag, unless a
 * later build changed the data) and append an entry for the new version.
 */
export const VERSIONS: readonly { version: string; ref: string }[] = [
  { version: "2.6", ref: "v2.6" },
  { version: "3.0", ref: "v3.0" },
  { version: "3.1", ref: "v3.1" },
  { version: "3.2", ref: "v3.2" },
  { version: "3.3", ref: "v3.3" },
  { version: "3.5", ref: "HEAD" },
];

const OUTPUT_FILE = "prefab-added-versions.json";
const GAME_VERSION_FILE = "game-version.json";
const INDEX_JSON_PATH = "public/prefabs/index.json";

export async function main(
  gameDir = vanillaDir(),
  platform: string = process.platform,
) {
  const { version: latest } = requireNonnull(VERSIONS.at(-1));
  await assertLatestVersionMatchesGame(latest, gameDir, platform);

  const outputPath = path.join(publishDir(), OUTPUT_FILE);
  const recorded = await readExistingOutput(outputPath);

  let totalAdded = 0;
  for (let i = 1; i < VERSIONS.length; i++) {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const { version, ref } = VERSIONS[i]!;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const previousRef = VERSIONS[i - 1]!.ref;

    const previousNames = readIndexJsonAt(previousRef);
    const currentNames = readIndexJsonAt(ref);
    const addedNames = [...currentNames].filter(
      (name) => !previousNames.has(name),
    );

    for (const name of addedNames) {
      const existingVersion = recorded[name];
      if (existingVersion === version) continue;
      if (existingVersion !== undefined) {
        throw new Error(
          `${name} is already recorded as added in version ${existingVersion}; ` +
            `refusing to also record it for version ${version}`,
        );
      }
      recorded[name] = version;
      totalAdded++;
    }
  }

  const sorted = Object.fromEntries(
    Object.entries(recorded).toSorted(([a], [b]) => a.localeCompare(b)),
  );
  await writeJsonFile(outputPath, sorted, { compact: true });
  await writeJsonFile(
    path.join(publishDir(), GAME_VERSION_FILE),
    { version: latest },
    { compact: true },
  );
  console.log(
    "Recorded %d newly added prefab(s) (%d total)",
    totalAdded,
    Object.keys(sorted).length,
  );
  return 0;
}

export async function assertLatestVersionMatchesGame(
  latest: string,
  gameDir: string,
  platform: string,
): Promise<void> {
  if (platform !== "win32") {
    console.warn(
      "WARNING: VERSIONS is not checked against the installed game on %s; " +
        "make sure its last entry is the installed version",
      platform,
    );
    return;
  }
  const gameVersion = await readGameVersion(gameDir);
  if (latest !== gameVersion) {
    throw new Error(
      `The installed game is ${gameVersion}, but the last entry of VERSIONS ` +
        `is ${latest}; update VERSIONS in tools/extract-added-prefabs.ts`,
    );
  }
}

function readIndexJsonAt(ref: string): Set<string> {
  const stdout = execFileSync("git", ["show", `${ref}:${INDEX_JSON_PATH}`], {
    cwd: projectRoot(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const json: unknown = JSON.parse(stdout);
  if (!Array.isArray(json) || !json.every((v) => typeof v === "string")) {
    throw new Error(`${INDEX_JSON_PATH} at ${ref} is not an array of strings`);
  }
  return new Set(json);
}

async function readExistingOutput(
  outputPath: string,
): Promise<{ [prefabName: string]: string }> {
  let text: string;
  try {
    text = await readFile(outputPath, "utf8");
  } catch (e) {
    if (isErrnoException(e) && e.code === "ENOENT") return {};
    throw e;
  }

  const json: unknown = JSON.parse(text);
  if (!isStringMap(json)) {
    throw new Error(`${outputPath} is not a flat string-to-string map`);
  }
  return json;
}

if (import.meta.main) handleMain(main());
