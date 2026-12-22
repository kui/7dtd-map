import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBlocks } from "../lib/xmls/blocks-xml.ts";
import { loadLoot } from "../lib/xmls/loot-xml.ts";
import { loadMaterials } from "../lib/xmls/materials-xml.ts";
import { parsePrefabXml } from "../lib/xmls/prefab-xml.ts";

const BLOCK = `<block name="a"><property name="p" value="v"/></block>`;
const MATERIAL = `<material id="a"><property name="p" value="v"/><property name="q" value="v"/></material>`;
const GROUPS = `<lootgroup name="a"/><lootgroup name="b"/>`;
const CONTAINERS = `<lootcontainer name="a"/><lootcontainer name="b"/>`;

describe("structure checks of the game xml loaders", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "xml-structure-"));
    file = path.join(dir, "test.xml");
  });
  afterEach(() => rm(dir, { recursive: true }));

  it.each([
    ["blocks", loadBlocks, `<blocks>${BLOCK}${BLOCK}</blocks>`],
    [
      "materials",
      loadMaterials,
      `<materials>${MATERIAL}${MATERIAL}</materials>`,
    ],
    [
      "loot",
      loadLoot,
      `<lootcontainers>${GROUPS}${CONTAINERS}</lootcontainers>`,
    ],
  ])("accepts well-formed %s", async (_, load, xml) => {
    await writeFile(file, xml);
    await expect(load(file)).resolves.toBeDefined();
  });

  it.each([
    ["blocks", loadBlocks, `<other>${BLOCK}${BLOCK}</other>`],
    ["blocks", loadBlocks, `<blocks><item name="a"/></blocks>`],
    ["materials", loadMaterials, `<other>${MATERIAL}${MATERIAL}</other>`],
    ["materials", loadMaterials, `<materials><item id="a"/></materials>`],
    ["loot", loadLoot, `<other>${GROUPS}${CONTAINERS}</other>`],
    ["loot", loadLoot, `<lootcontainers>${GROUPS}</lootcontainers>`],
    ["loot", loadLoot, `<lootcontainers>${CONTAINERS}</lootcontainers>`],
    ["prefab", parsePrefabXml, `<other><property name="a" value="b"/></other>`],
    ["prefab", parsePrefabXml, `<prefab><item name="a"/></prefab>`],
  ])("rejects %s xml with an unknown shape: %#", async (_, load, xml) => {
    await writeFile(file, xml);
    await expect(load(file)).rejects.toThrow(`Unexpected structure in ${file}`);
  });
});
