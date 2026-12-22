import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertLatestVersionMatchesGame,
  main as extractAddedPrefabs,
  VERSIONS,
} from "../extract-added-prefabs.ts";
import { readGameVersion } from "../lib/game-version.ts";
import { publishDir } from "../lib/utils.ts";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "game-version-test-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true });
});

async function writeConfig(identityElement: string) {
  await fs.writeFile(
    path.join(dir, "MicrosoftGame.Config"),
    `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<Game configVersion="1">
  ${identityElement}
  <StoreId>9P0617LN3SF9</StoreId>
</Game>`,
  );
}

function identity(version: string) {
  return `<Identity Name="TheFunPimps.7DaystoDiePC" Version="${version}" />`;
}

describe("readGameVersion", () => {
  it.each([
    ["1.350.16.0", "3.5"],
    ["1.351.2.0", "3.5"],
    ["1.400.120.0", "4.0"],
  ])("reads %s as %s", async (version, expected) => {
    await writeConfig(identity(version));
    await expect(readGameVersion(dir)).resolves.toBe(expected);
  });

  it.each([
    "2.350.16.0",
    "11.350.16.0",
    "1.35.16.0",
    "1.3500.16.0",
    "1.350.16.1",
    "1.350.16",
    "1.350.16.01",
  ])("rejects the unknown format %s", async (version) => {
    await writeConfig(identity(version));
    await expect(readGameVersion(dir)).rejects.toThrow(
      `MicrosoftGame.Config: ${version}`,
    );
  });

  it("rejects a config without Identity", async () => {
    await writeConfig("");
    await expect(readGameVersion(dir)).rejects.toThrow("Unexpected Identity");
  });

  it("rejects a directory without the config", async () => {
    await expect(readGameVersion(dir)).rejects.toThrow("MicrosoftGame.Config");
  });
});

describe("assertLatestVersionMatchesGame", () => {
  it("accepts the version of the installed game", async () => {
    await writeConfig(identity("1.350.16.0"));
    await expect(
      assertLatestVersionMatchesGame("3.5", dir, "win32"),
    ).resolves.toBeUndefined();
  });

  it("rejects another version", async () => {
    await writeConfig(identity("1.350.16.0"));
    await expect(
      assertLatestVersionMatchesGame("3.4", dir, "win32"),
    ).rejects.toThrow("The installed game is 3.5, but the last entry");
  });

  it.each(["darwin", "linux"])("only warns on %s", async (platform) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await assertLatestVersionMatchesGame("3.4", "no-such-dir", platform);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("not checked"),
      platform,
    );
  });
});

describe("extract-added-prefabs", () => {
  it("has published the last entry of VERSIONS as the game version", async () => {
    const file = path.join(publishDir(), "game-version.json");
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({
      version: VERSIONS.at(-1)?.version,
    });
  });

  it("stops when VERSIONS does not end with the installed version", async () => {
    await writeConfig(identity("1.990.1.0"));
    await expect(extractAddedPrefabs(dir, "win32")).rejects.toThrow(
      `The installed game is 9.9, but the last entry of VERSIONS is ${VERSIONS.at(-1)?.version ?? ""}`,
    );
  });
});
