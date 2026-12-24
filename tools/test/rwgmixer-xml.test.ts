import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseRwgmixerXml } from "../lib/xmls/rwgmixer-xml.ts";

describe("parseRwgmixerXml", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "rwgmixer-"));
    file = path.join(dir, "rwgmixer.xml");
  });
  afterEach(() => rm(dir, { recursive: true }));

  it("reads districts with and without a preview color", async () => {
    await writeFile(
      file,
      `<rwgmixer>
        <district name="downtown">
          <property name="preview_color" value="1,0.5,0"/>
          <property name="other" value="x"/>
        </district>
        <district name="rural"><property name="other" value="x"/></district>
        <district name="empty"/>
      </rwgmixer>`,
    );
    expect(await parseRwgmixerXml(file)).toEqual([
      { name: "downtown", previewColor: [1, 0.5, 0] },
      { name: "rural", previewColor: null },
      { name: "empty", previewColor: null },
    ]);
  });

  it.each([
    ["the root element is renamed", `<mixer><district name="a"/></mixer>`],
    ["there is no district", `<rwgmixer><zone name="a"/></rwgmixer>`],
    ["a district has no name", `<rwgmixer><district id="a"/></rwgmixer>`],
    ["a district name is empty", `<rwgmixer><district name=""/></rwgmixer>`],
    [
      "only one of the districts has a name",
      `<rwgmixer><district name="a"/><district id="b"/></rwgmixer>`,
    ],
    [
      "a property has no name",
      `<rwgmixer><district name="a"><property value="b"/></district></rwgmixer>`,
    ],
    [
      "a property has no value",
      `<rwgmixer><district name="a"><property name="b"/></district></rwgmixer>`,
    ],
  ])("throws naming the file when %s", async (_, xml) => {
    await writeFile(file, xml);
    await expect(parseRwgmixerXml(file)).rejects.toThrow(file);
  });

  it.each(["1,0", "1,0,x", "1,0,0.5x", "1,0,"])(
    "throws on the preview color %s",
    async (color) => {
      await writeFile(
        file,
        `<rwgmixer><district name="a"><property name="preview_color" value="${color}"/></district></rwgmixer>`,
      );
      await expect(parseRwgmixerXml(file)).rejects.toThrow(color);
    },
  );
});
