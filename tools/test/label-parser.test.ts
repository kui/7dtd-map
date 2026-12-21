import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANGUAGES, parseLabel } from "../lib/label-parser.ts";

describe("parseLabel", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "labels-"));
    file = path.join(dir, "Localization.csv");
  });
  afterEach(() => rm(dir, { recursive: true }));

  function csv(columns: string[], values: string[]): string {
    return `${columns.join(",")}\n${values.join(",")}\n`;
  }

  it("reads a line that has every language column", async () => {
    await writeFile(
      file,
      csv(["Key", "File", ...LANGUAGES], ["wood", "items", ...LANGUAGES]),
    );
    const labels = await parseLabel(file);
    expect(labels.get("wood")).toMatchObject({
      key: "wood",
      file: "items",
      japanese: "japanese",
    });
  });

  it.each([
    ["the key is empty", ["Key", "File", ...LANGUAGES], ""],
    ["the File column is missing", ["Key", ...LANGUAGES], "wood"],
    ["a language column is missing", ["Key", "File", "english"], "wood"],
  ])("throws naming the file when %s", async (_, columns, key) => {
    await writeFile(file, csv(columns, [key, ...columns.slice(1)]));
    await expect(parseLabel(file)).rejects.toThrow(file);
  });
});
