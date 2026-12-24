import { Buffer } from "node:buffer";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { Label } from "../lib/label-parser.ts";
import { LANGUAGES } from "../lib/label-parser.ts";
import type { PrefabProperty } from "../lib/prefab-html.ts";
import { buildSleeperVolumes, prefabHtml } from "../lib/prefab-html.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("prefabHtml", () => {
  const SLEEPERS = `
    <property name="SleeperVolumeGroup" value="groupA,2,2,groupB,3,5" />
    <property name="SleeperVolumeGroupId" value="7,8" />
    <property name="SleeperVolumeGameStageAdjust" value="Hard" />
    <property name="SleeperVolumeFlags" value="4,6" />
    <property name="SleeperIsBossVolume" value="True,False" />
    <property name="SleeperIsLootVolume" value="False,True" />
    <property name="SleeperIsQuestExclude" value="True,False" />
    <property name="SleeperVolumeSize" value="10,11,12#13,14,15" />
    <property name="SleeperVolumeStart" value="20,21,22#23,24,25" />`;

  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "prefab-html-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true });
  });

  interface Fixture {
    name?: string;
    properties?: string;
    dimensions?: [number, number, number];
    /** Block ID of every cell, so its length is the product of `dimensions`. */
    cells?: number[];
    blockNames?: [number, string][];
    labels?: Record<string, string>;
  }

  async function buildPage({
    name = "test_house_01",
    properties = '<property name="Zoning" value="none" />',
    dimensions = [1, 1, 1],
    cells = [0],
    blockNames = [[0, "air"]],
    labels = {},
  }: Fixture = {}): Promise<string> {
    const xml = path.join(dir, `${name}.xml`);
    const nim = path.join(dir, `${name}.blocks.nim`);
    const tts = path.join(dir, `${name}.tts`);
    await writeFile(xml, `<prefab>${properties}</prefab>`);
    await writeFile(nim, nimBytes(blockNames));
    await writeFile(tts, ttsBytes(dimensions, cells));
    return prefabHtml(
      xml,
      nim,
      tts,
      new Map(Object.entries(labels).map(([k, v]) => [k, englishLabel(k, v)])),
    );
  }

  function nimBytes(blockNames: [number, string][]): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(1, 0);
    header.writeUInt32LE(blockNames.length, 4);
    const body = blockNames.map(([id, name]) => {
      const entry = Buffer.alloc(5);
      entry.writeUInt32LE(id, 0);
      entry.writeUInt8(Buffer.byteLength(name), 4);
      return Buffer.concat([entry, Buffer.from(name)]);
    });
    return Buffer.concat([header, ...body]);
  }

  function ttsBytes(
    dimensions: [number, number, number],
    cells: number[],
  ): Buffer {
    const buf = Buffer.alloc(14 + cells.length * 4);
    buf.write("tts\0", 0);
    buf.writeUInt32LE(19, 4);
    dimensions.forEach((n, i) => buf.writeUInt16LE(n, 8 + i * 2));
    cells.forEach((id, i) => buf.writeUInt32LE(id, 14 + i * 4));
    return buf;
  }

  function englishLabel(key: string, english: string): Label {
    const others = Object.fromEntries(LANGUAGES.map((l) => [l, `${l} text`]));
    return { ...others, key, file: "test", english } as Label;
  }

  /** The text a browser would show for a piece of HTML without tags. */
  function textOf(html: string): string {
    if (/[<"]|&(?!(lt|gt|amp|quot);)/.test(html)) {
      throw new Error(`Unescaped text: ${html}`);
    }
    return html
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .trim();
  }

  function textByClass(page: string, className: string): string | undefined {
    const m = new RegExp(`class="${className}"[^>]*>([^]*?)</`).exec(page);
    return m?.[1] === undefined ? undefined : textOf(m[1]);
  }

  function section(page: string, id: string): string {
    const m = new RegExp(`<section id="${id}">([^]*?)</section>`).exec(page);
    if (m?.[1] === undefined) throw new Error(`No section: ${id}`);
    return m[1];
  }

  function rows(page: string, sectionId: string): string[][] {
    return [
      ...section(page, sectionId).matchAll(/<tr[^>]*>([^]*?)<\/tr>/g),
    ].map(([, row]) =>
      [...row.matchAll(/<(t[hd])[^>]*>([^]*?)<\/\1>/g)].map(([, , cell]) =>
        textOf(cell),
      ),
    );
  }

  function sleeperVolumeRows(page: string): Record<string, string>[] {
    const [header, ...body] = rows(page, "sleeper-volumes");
    return body.map((row) =>
      Object.fromEntries(header.map((name, i) => [name, row[i]])),
    );
  }

  it("shows the prefab name and its English label", async () => {
    const page = await buildPage({ labels: { test_house_01: "Test House" } });
    expect(textByClass(page, "prefab_name")).toBe("test_house_01");
    expect(textByClass(page, "prefab_label")).toBe("Test House");
    expect(page).toContain("<title>Test House / test_house_01</title>");
    expect(page).toMatch(
      /<meta name="description" content="[^"]*Test House \/ test_house_01"/,
    );
    expect(page).toContain('src="test_house_01.jpg"');
  });

  it("shows - for a prefab without a label", async () => {
    const page = await buildPage({ labels: { other_house: "Other House" } });
    expect(textByClass(page, "prefab_label")).toBe("-");
  });

  it.each([
    ["3", "💀3"],
    ["0", ""],
  ])("shows the difficulty tier %s as '%s'", async (tier, shown) => {
    const page = await buildPage({
      properties: `
        <property name="Zoning" value="none" />
        <property name="DifficultyTier" value="${tier}" />`,
    });
    expect(textByClass(page, "prefab-tier")).toBe(shown);
  });

  it("shows no difficulty for a prefab without a DifficultyTier", async () => {
    expect(textByClass(await buildPage(), "prefab-tier")).toBe("");
  });

  it("lists the properties by name, without the class containers", async () => {
    const page = await buildPage({
      properties: `
        <property name="Zoning" value="commercial" />
        <property name="editorGroups" value="house old" />
        <property class="Stats">
          <property name="TotalVertices" value="280910" />
        </property>
        <property name="AllowedTownships" value="" />`,
    });
    expect(rows(page, "xml")).toEqual([
      ["AllowedTownships", ""],
      ["editorGroups", "house old"],
      ["Zoning", "commercial"],
    ]);
  });

  it("shows the size along each axis", async () => {
    const page = await buildPage({
      dimensions: [2, 1, 3],
      cells: [0, 0, 0, 0, 0, 0],
    });
    expect(rows(page, "dimensions")).toEqual([
      ["x", "2"],
      ["y", "1"],
      ["z", "3"],
    ]);
  });

  it("lists the blocks by name with their label and count", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = await buildPage({
      dimensions: [2, 1, 3],
      cells: [300, 0, 5, 300, 0, 300],
      blockNames: [
        [5, "woodChair"],
        [300, "Bookcase"],
        [0, "air"],
        [6, "unusedBlock"],
      ],
      labels: { woodChair: "Wooden Chair", Bookcase: "Book Case" },
    });
    expect(rows(page, "blocks")).toEqual([
      ["ID", "Name", "Count"],
      ["air", "-", "2"],
      ["Bookcase", "Book Case", "3"],
      ["unusedBlock", "-", "0"],
      ["woodChair", "Wooden Chair", "1"],
    ]);
  });

  it("does not warn when the cells use exactly the named blocks", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await buildPage({
      dimensions: [2, 1, 1],
      cells: [0, 5],
      blockNames: [
        [0, "air"],
        [5, "woodChair"],
      ],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a block ID without a name and leaves it out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = await buildPage({ dimensions: [3, 1, 1], cells: [0, 9, 9] });
    expect(rows(page, "blocks").slice(1)).toEqual([["air", "-", "1"]]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.stringContaining("test_house_01.xml"),
      [[9, 2]],
    );
  });

  it("warns about a named block that no cell uses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await buildPage({
      blockNames: [
        [0, "air"],
        [6, "unusedBlock"],
      ],
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.stringContaining("test_house_01.xml"),
      [expect.objectContaining({ name: "unusedBlock" })],
    );
  });

  describe("escapes the text from the game files", () => {
    const TEXT = `"Rods" & <b>Reels</b> &lt;`;
    const XML_TEXT = TEXT.replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");

    it("in the prefab label", async () => {
      const page = await buildPage({ labels: { test_house_01: TEXT } });
      const description = /<meta name="description" content="([^"]*)">/.exec(
        page,
      );
      expect(textOf(description?.[1] ?? "")).toBe(
        `7 Days to Die prefab information and block statistics for ${TEXT} / test_house_01`,
      );
      const title = /<title>([^]*?)<\/title>/.exec(page);
      expect(textOf(title?.[1] ?? "")).toBe(`${TEXT} / test_house_01`);
      expect(textByClass(page, "prefab_label")).toBe(TEXT);
    });

    it("in the prefab name", async () => {
      // WHY: Windows allows no `<` or `"` in a file name.
      const page = await buildPage({ name: "rods & reels" });
      expect(page).toContain("<title>- / rods &amp; reels</title>");
      expect(page).toContain('for - / rods &amp; reels">');
      expect(page).toContain('<img src="rods &amp; reels.jpg">');
      expect(textByClass(page, "prefab_name")).toBe("rods & reels");
    });

    it("in the name and the value of a property", async () => {
      const page = await buildPage({
        properties: `<property name="${XML_TEXT}" value="${XML_TEXT}" />`,
      });
      expect(rows(page, "xml")).toEqual([[TEXT, TEXT]]);
    });

    it("in the difficulty tier", async () => {
      const page = await buildPage({
        properties: `
          <property name="Zoning" value="none" />
          <property name="DifficultyTier" value="${XML_TEXT}" />`,
      });
      expect(textByClass(page, "prefab-tier")).toBe(`💀${TEXT}`);
    });

    it("in the name and the label of a block", async () => {
      const page = await buildPage({
        blockNames: [[0, TEXT]],
        labels: { [TEXT]: TEXT },
      });
      expect(rows(page, "blocks")[1]).toEqual([TEXT, TEXT, "1"]);
    });

    it("in the group and GameStageAdjust of a sleeper volume", async () => {
      const page = await buildPage({
        properties: SLEEPERS.replace("groupA", XML_TEXT).replace(
          "Hard",
          XML_TEXT,
        ),
      });
      expect(sleeperVolumeRows(page)[0]).toMatchObject({
        Group: TEXT,
        GameStageAdjust: TEXT,
      });
    });
  });

  it("shows every field of the sleeper volumes", async () => {
    const page = await buildPage({ properties: SLEEPERS });
    expect(sleeperVolumeRows(page)).toEqual([
      {
        "#": "0",
        Group: "groupA",
        Count: "2",
        GroupId: "7",
        GameStageAdjust: "Hard",
        Flags: "4",
        IsBoss: "✓",
        IsLoot: "-",
        IsQuestExclude: "✓",
        Size: "10x11x12",
        Start: "20x21x22",
      },
      {
        "#": "1",
        Group: "groupB",
        Count: "3-5",
        GroupId: "8",
        GameStageAdjust: "-",
        Flags: "6",
        IsBoss: "-",
        IsLoot: "✓",
        IsQuestExclude: "-",
        Size: "13x14x15",
        Start: "23x24x25",
      },
    ]);
  });

  it.each([
    ["a range", "groupA,2,2,groupB,3,5", "5-7"],
    ["one number", "groupA,2,2,groupB,3,3", "5"],
  ])("shows the total sleeper count as %s", async (_, groups, total) => {
    const page = await buildPage({
      properties: SLEEPERS.replace("groupA,2,2,groupB,3,5", groups),
    });
    const html = section(page, "sleeper-volumes");
    expect(html).toMatch(new RegExp(`Total Count: ${total}\\s*<`));
    expect(html).not.toContain("No SleeperVolumes");
  });

  it("says so when there are no sleeper volumes", async () => {
    const page = await buildPage();
    expect(rows(page, "sleeper-volumes")).toEqual([]);
    expect(section(page, "sleeper-volumes")).toContain("No SleeperVolumes");
  });
});

describe("buildSleeperVolumes", () => {
  function baseProps(): PrefabProperty[] {
    return [
      { name: "SleeperVolumeGroup", value: "groupA,1,2,groupB,3,4" },
      { name: "SleeperVolumeGroupId", value: "0,1" },
      { name: "SleeperVolumeFlags", value: "0,0" },
      { name: "SleeperVolumeSize", value: "1,2,3#4,5,6" },
      { name: "SleeperVolumeStart", value: "0,0,0#1,1,1" },
    ];
  }

  it("defaults isLoot/isQuestExclude/isBoss to false when the property is shorter than groups", () => {
    // WHY: previously requireNonnull(arr[i]) threw when the boolean array had fewer entries than the group list, silently dropping the prefab in generate-prefab-html.ts.
    const props: PrefabProperty[] = [
      ...baseProps(),
      { name: "SleeperIsBossVolume", value: "True" },
      { name: "SleeperIsLootVolume", value: "True" },
      { name: "SleeperIsQuestExclude", value: "True" },
    ];
    const volumes = buildSleeperVolumes(props);
    expect(volumes.length).toBe(2);
    expect(volumes[0].isBoss).toBe(true);
    expect(volumes[0].isLoot).toBe(true);
    expect(volumes[0].isQuestExclude).toBe(true);
    expect(volumes[1].isBoss).toBe(false);
    expect(volumes[1].isLoot).toBe(false);
    expect(volumes[1].isQuestExclude).toBe(false);
  });

  it("defaults all booleans to false when the properties are absent", () => {
    const volumes = buildSleeperVolumes(baseProps());
    expect(volumes.length).toBe(2);
    for (const v of volumes) {
      expect(v.isBoss).toBe(false);
      expect(v.isLoot).toBe(false);
      expect(v.isQuestExclude).toBe(false);
    }
  });

  it("returns [] when SleeperVolumeGroup is absent", () => {
    expect(buildSleeperVolumes([])).toEqual([]);
  });

  it.each(["1,2", "1,x,3", "1x,2,3", "1,2.9,3"])(
    "throws on the volume size %s",
    (size) => {
      const props = baseProps().map((p) =>
        p.name === "SleeperVolumeSize" ? { ...p, value: `${size}#4,5,6` } : p,
      );
      expect(() => buildSleeperVolumes(props)).toThrow(
        `sleeper volume size "${size}"`,
      );
    },
  );

  it("throws the original message when SleeperVolumeFlags is missing", () => {
    // INVARIANT: error message texts are part of the contract and must not regress.
    const props = baseProps().filter((p) => p.name !== "SleeperVolumeFlags");
    expect(() => buildSleeperVolumes(props)).toThrow(
      "SleeperVolumeFlags is not found",
    );
  });

  it("defaults flags to 0 when the property is shorter than groups", () => {
    // WHY: the 7DTD binary also falls back to 0 for missing flags entries.
    const props: PrefabProperty[] = [
      { name: "SleeperVolumeGroup", value: "groupA,1,2,groupB,3,4" },
      { name: "SleeperVolumeGroupId", value: "0,1" },
      { name: "SleeperVolumeFlags", value: "1" },
      { name: "SleeperVolumeSize", value: "1,2,3#4,5,6" },
      { name: "SleeperVolumeStart", value: "0,0,0#1,1,1" },
    ];
    const volumes = buildSleeperVolumes(props);
    expect(volumes.length).toBe(2);
    expect(volumes[0].flags).toBe(1);
    expect(volumes[1].flags).toBe(0);
  });

  it("maps every property to its volume", () => {
    const props: PrefabProperty[] = [
      { name: "SleeperVolumeGroup", value: "groupA,1,2, groupB ,3,4" },
      { name: "SleeperVolumeGroupId", value: "7,8" },
      { name: "SleeperVolumeGameStageAdjust", value: "Hard, Easy " },
      { name: "SleeperVolumeFlags", value: "5,6" },
      { name: "SleeperIsBossVolume", value: "True,False" },
      { name: "SleeperIsLootVolume", value: "False,True" },
      { name: "SleeperIsQuestExclude", value: "True,False" },
      { name: "SleeperVolumeSize", value: "10, 11, 12#13, 14, 15" },
      { name: "SleeperVolumeStart", value: "-20, 21, 22#23, 24, 25" },
    ];
    expect(buildSleeperVolumes(props)).toEqual([
      {
        group: "groupA",
        count: [1, 2],
        groupId: 7,
        gameStageAdjust: "Hard",
        flags: 5,
        isBoss: true,
        isLoot: false,
        isQuestExclude: true,
        size: [10, 11, 12],
        start: [-20, 21, 22],
      },
      {
        group: "groupB",
        count: [3, 4],
        groupId: 8,
        gameStageAdjust: "Easy",
        flags: 6,
        isBoss: false,
        isLoot: true,
        isQuestExclude: false,
        size: [13, 14, 15],
        start: [23, 24, 25],
      },
    ]);
  });

  it.each([
    ["absent", undefined, ["", ""]],
    ["shorter than groups", "Hard", ["Hard", ""]],
  ])(
    "defaults gameStageAdjust to empty when the property is %s",
    (_, value, expected) => {
      const props = baseProps();
      if (value !== undefined) {
        props.push({ name: "SleeperVolumeGameStageAdjust", value });
      }
      const volumes = buildSleeperVolumes(props);
      expect(volumes.map((v) => v.gameStageAdjust)).toEqual(expected);
    },
  );

  it.each(["SleeperVolumeGroupId", "SleeperVolumeSize", "SleeperVolumeStart"])(
    "throws when %s is missing",
    (name) => {
      const props = baseProps().filter((p) => p.name !== name);
      expect(() => buildSleeperVolumes(props)).toThrow(`${name} is not found`);
    },
  );

  it.each([
    ["SleeperVolumeGroupId", "0", "groupId is not found: index=1"],
    ["SleeperVolumeSize", "1,2,3", "size is not found: index=1"],
    ["SleeperVolumeStart", "0,0,0", "start is not found: index=1"],
  ])("throws when %s is shorter than groups", (name, value, message) => {
    const props = baseProps().map((p) =>
      p.name === name ? { name, value } : p,
    );
    expect(() => buildSleeperVolumes(props)).toThrow(message);
  });

  it.each([
    ["groupA,1", "", "groupA,1,"],
    ["groupA,x,2", "x", "groupA,x,2"],
    ["groupA,1,2x", "2x", "groupA,1,2x"],
    ["groupA,1,2,groupB", "", "groupB,,"],
  ])("throws on the volume groups %s", (value, count, group) => {
    const props = baseProps().map((p) =>
      p.name === "SleeperVolumeGroup" ? { ...p, value } : p,
    );
    expect(() => buildSleeperVolumes(props)).toThrow(
      `Invalid integer "${count}" in sleeper volume group "${group}"`,
    );
  });

  it.each(["SleeperVolumeGroupId", "SleeperVolumeFlags"])(
    "throws on a malformed number in %s",
    (name) => {
      const props = baseProps().map((p) =>
        p.name === name ? { name, value: "0,1x" } : p,
      );
      expect(() => buildSleeperVolumes(props)).toThrow(
        `Invalid integer "1x" in ${name}`,
      );
    },
  );

  it("throws on an invalid volume start", () => {
    const props = baseProps().map((p) =>
      p.name === "SleeperVolumeStart" ? { ...p, value: "0,0,0#1,1" } : p,
    );
    expect(() => buildSleeperVolumes(props)).toThrow(
      'Invalid sleeper volume start "1,1"',
    );
  });
});
