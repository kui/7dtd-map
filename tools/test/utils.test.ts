import process from "node:process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  globFiles,
  isErrnoException,
  isStringMap,
  parseDecimal,
  parseInteger,
  program,
  writeJsonFile,
} from "../lib/utils.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("globFiles", () => {
  it("returns sorted absolute paths of files only", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "globfiles-"));
    try {
      await fs.mkdir(path.join(root, "b", "dir.xml"), { recursive: true });
      await fs.mkdir(path.join(root, "a"));
      await fs.writeFile(path.join(root, "b", "y.xml"), "");
      await fs.writeFile(path.join(root, "a", "x.xml"), "");
      await fs.writeFile(path.join(root, "a", "x.txt"), "");

      expect(await globFiles(root, "*/*.xml")).toEqual([
        path.join(root, "a", "x.xml"),
        path.join(root, "b", "y.xml"),
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("writeJsonFile", () => {
  let root = "";
  let file = "";

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "writejson-"));
    file = path.join(root, "out.json");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function write(json: unknown, options?: { compact?: boolean }) {
    await writeJsonFile(file, json, options);
    return fs.readFile(file, "utf8");
  }

  it("writes tab-indented JSON by default", async () => {
    expect(await write({ a: [1, 2], b: { c: "d" }, e: [], f: {} })).toBe(
      '{\n\t"a": [\n\t\t1,\n\t\t2\n\t],\n\t"b": {\n\t\t"c": "d"\n\t},\n\t"e": [],\n\t"f": {}\n}',
    );
  });

  describe("compact", () => {
    const compact = { compact: true };

    it("writes one entry per line without indentation or spaces", async () => {
      const json = { a: { b: 1, c: { d: "e f" } }, 'g"h': true };
      expect(await write(json, compact)).toBe(
        '{\n"a":{\n"b":1,\n"c":{\n"d":"e f"\n}\n},\n"g\\"h":true\n}',
      );
    });

    it("keeps arrays of primitives on a single line", async () => {
      const json = { a: [1, -2.5, "x\ny", true, false, null] };
      expect(await write(json, compact)).toBe(
        '{\n"a":[1,-2.5,"x\\ny",true,false,null]\n}',
      );
    });

    it("puts each item of other arrays on its own line", async () => {
      const json = [1, [2, 3], { a: 4 }, [[5]]];
      expect(await write(json, compact)).toBe(
        '[\n1,\n[2,3],\n{\n"a":4\n},\n[\n[5]\n]\n]',
      );
    });

    it("writes empty arrays and objects without line breaks", async () => {
      expect(await write([], compact)).toBe("[]");
      expect(await write({}, compact)).toBe("{}");
      expect(await write({ a: [], b: {}, c: [[], {}] }, compact)).toBe(
        '{\n"a":[],\n"b":{},\n"c":[\n[],\n{}\n]\n}',
      );
    });
  });

  describe.each([
    ["by default", undefined],
    ["with compact", { compact: true }],
  ])("%s", (_mode, options) => {
    it.each([
      ["undefined", undefined, "out.json: undefined"],
      ["an undefined property", { a: undefined }, 'out.json["a"]: undefined'],
      ["an undefined array item", [1, undefined], "out.json[1]: undefined"],
      // eslint-disable-next-line no-sparse-arrays
      ["an array hole", { a: [, 1] }, 'out.json["a"][0]: undefined'],
      ["NaN", { a: { b: NaN } }, 'out.json["a"]["b"]: NaN'],
      ["Infinity", [[], [-Infinity]], "out.json[1][0]: -Infinity"],
      ["a Map", { a: new Map([[1, 2]]) }, 'out.json["a"]: Map(1)'],
      ["a Date", { a: new Date(0) }, 'out.json["a"]: 1970-01-01'],
      ["a boxed string", [Object("s")], "out.json[0]: [String: 's']"],
      ["a function", { a: () => 0 }, 'out.json["a"]: [Function: a]'],
      ["a symbol", [Symbol("s")], "out.json[0]: Symbol(s)"],
      ["a bigint", { a: 1n }, 'out.json["a"]: 1n'],
    ])(
      "throws on %s with its location and writes no file",
      async (_, json, at) => {
        await expect(writeJsonFile(file, json, options)).rejects.toThrow(
          `Unsupported JSON value at ${at}`,
        );
        await expect(fs.access(file)).rejects.toThrow("ENOENT");
      },
    );

    it("accepts an object without a prototype", async () => {
      const json: unknown = Object.assign(Object.create(null), { a: 1 });
      expect(JSON.parse(await write(json, options))).toEqual({ a: 1 });
    });
  });
});

describe("parseInteger", () => {
  it.each([
    ["12", 12],
    ["-3", -3],
    ["007", 7],
    [" 5 ", 5],
  ])("parses %j", (raw, expected) => {
    expect(parseInteger(raw, "test")).toBe(expected);
  });

  it.each([
    "",
    " ",
    "1x",
    "x1",
    "1.5",
    "1 2",
    "0x10",
    "1e3",
    "9007199254740993",
  ])("throws on %j naming the value and its source", (raw) => {
    expect(() => parseInteger(raw, "Size of foo")).toThrow(
      `Invalid integer "${raw}" in Size of foo`,
    );
  });
});

describe("parseDecimal", () => {
  it.each([
    ["0.25", 0.25],
    [".5", 0.5],
    ["-1.0", -1],
    ["3", 3],
    ["12.5", 12.5],
    [".25", 0.25],
    [" 1 ", 1],
  ])("parses %j", (raw, expected) => {
    expect(parseDecimal(raw, "test")).toBe(expected);
  });

  it.each(["", ".", "0.5x", "x0.5", "0.5.1", "1,5", "NaN", "Infinity"])(
    "throws on %j naming the value and its source",
    (raw) => {
      expect(() => parseDecimal(raw, "prob of foo")).toThrow(
        `Invalid decimal "${raw}" in prob of foo`,
      );
    },
  );
});

describe("isErrnoException", () => {
  it("accepts errors carrying a string code", async () => {
    const e: unknown = await fs
      .readFile(path.join(os.tmpdir(), "no-such-file-for-test"))
      .catch((err: unknown) => err);
    expect(isErrnoException(e)).toBe(true);
  });

  it("rejects values without a string code", () => {
    expect(isErrnoException(new Error("x"))).toBe(false);
    expect(isErrnoException(null)).toBe(false);
    expect(isErrnoException("ENOENT")).toBe(false);
  });
});

describe("program", () => {
  it("returns the basename of process.argv[1]", () => {
    const saved = process.argv;
    try {
      process.argv = [saved[0] ?? "node", "/tmp/foo.ts"];
      expect(program()).toBe("foo.ts");
    } finally {
      process.argv = saved;
    }
  });

  it("throws a diagnostic error when process.argv[1] is missing", () => {
    const saved = process.argv;
    try {
      process.argv = [saved[0] ?? "node"];
      expect(() => program()).toThrow("Unexpected process.argv:");
    } finally {
      process.argv = saved;
    }
  });
});

describe("isStringMap", () => {
  it.each([[{}], [{ a: "b" }]])("accepts %j", (v) => {
    expect(isStringMap(v)).toBe(true);
  });

  it.each([[null], ["a"], [["a"]], [{ a: "b", c: 1 }]])("rejects %j", (v) => {
    expect(isStringMap(v)).toBe(false);
  });
});
