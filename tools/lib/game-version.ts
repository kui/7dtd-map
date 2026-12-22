import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { parse as parseXml } from "@libs/xml";
import { isRecord } from "./utils.ts";

/** Returns the version of the installed game without its patch, e.g. `"3.5"`. */
export async function readGameVersion(gameDir: string): Promise<string> {
  const file = path.join(gameDir, "MicrosoftGame.Config");
  const { Game: game } = parseXml(await readFile(file, "utf8"));
  const identity = isRecord(game) ? game["Identity"] : undefined;
  const version = isRecord(identity) ? String(identity["@Version"]) : "";
  // WHY: "1.350.16.0" is V 3.5.0 (b16): the second part is major, minor, patch.
  const [, major, minor] = /^1\.(\d)(\d)\d\.\d+\.0$/.exec(version) ?? [];
  if (major === undefined || minor === undefined) {
    throw new Error(`Unexpected Identity Version in ${file}: ${version}`);
  }
  return `${major}.${minor}`;
}
