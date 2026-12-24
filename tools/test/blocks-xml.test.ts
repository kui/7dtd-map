import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { loadBlocks, parseCount } from "../lib/xmls/blocks-xml.ts";
import { Materials } from "../lib/xmls/materials-xml.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("parseCount", () => {
  it.each([
    ["5", [5, 5]],
    ["3,5", [3, 5]],
    ["3,0", [3, 0]],
    ["0,0", [0, 0]],
  ])("parses %s", (raw, expected) => {
    expect(parseCount(raw, "foo")).toEqual(expected);
  });

  it.each(["", "abc", "1x", "3-5", "3,", "1,2,3"])("throws on %j", (raw) => {
    expect(() => parseCount(raw, "foo")).toThrow(`drop count "${raw}" of foo`);
  });
});

describe("loadBlocks", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "blocks-"));
  });
  afterEach(() => rm(dir, { recursive: true }));

  async function load(block: string) {
    const file = path.join(dir, "blocks.xml");
    await writeFile(
      file,
      `<blocks><block name="foo">${block}</block><block name="bar"/></blocks>`,
    );
    return loadBlocks(file);
  }

  async function loadFoo(block: string) {
    const blocks = await load(block);
    const [foo] = blocks.find((b) => b.name === "foo");
    return { blocks, foo };
  }

  it("reads the numbers of a drop", async () => {
    const { foo } = await loadFoo(
      `<drop event="Harvest" name="a" count="1,3" prob=".5" stick_chance="0"/>
       <drop event="Destroy" name="b" count="2"/>`,
    );
    expect(foo.drops).toMatchObject([
      { count: [1, 3], prob: 0.5, stickChance: 0 },
      { count: [2, 2], prob: undefined, stickChance: undefined },
    ]);
  });

  it.each([
    ["prob", "0.5x"],
    ["prob", ""],
    ["stick_chance", "x"],
  ])("throws on a drop with %s=%j", async (name, value) => {
    await expect(
      load(`<drop event="Harvest" name="a" count="1" ${name}="${value}"/>`),
    ).rejects.toThrow(`Invalid decimal "${value}" in drop ${name} of foo`);
  });

  describe("getMaxDamage", () => {
    const materials = new Materials([
      { id: "wood", properties: { MaxDamage: "70" } },
      { id: "air", properties: {} },
      { id: "bad", properties: { MaxDamage: "70x" } },
    ]);

    it.each([
      ["its own value", { Material: "wood", MaxDamage: "50" }, 50],
      ["the value of its material", { Material: "wood" }, 70],
      ["null for a material without one", { Material: "air" }, null],
    ])("returns %s", async (_, props, expected) => {
      const { blocks, foo } = await loadFoo(properties(props));
      expect(blocks.getMaxDamage(foo, materials)).toBe(expected);
    });

    it.each([
      [{ MaxDamage: "50x" }, 'Invalid integer "50x" in MaxDamage of block foo'],
      [{ MaxDamage: "" }, 'Invalid integer "" in MaxDamage of block foo'],
      [
        { Material: "bad" },
        'Invalid integer "70x" in MaxDamage of material bad',
      ],
    ])("throws on %j", async (props, message) => {
      const { blocks, foo } = await loadFoo(properties(props));
      expect(() => blocks.getMaxDamage(foo, materials)).toThrow(message);
    });

    function properties(props: Record<string, string>): string {
      return Object.entries(props)
        .map(([name, value]) => `<property name="${name}" value="${value}"/>`)
        .join("");
    }
  });
});
