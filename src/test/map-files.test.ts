import { decode, encode, type ImageData } from "fast-png";
import {
  filterWorldFileNames,
  hasPreferWorldFileNameIn,
  Processor,
  type WorldFileName,
} from "../../lib/map-files.ts";
import { describe, expect, it } from "vitest";

async function processBytes(
  name: WorldFileName,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await new Processor(name).process(
    new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(),
    new WritableStream({
      write(c) {
        chunks.push(c);
      },
    }),
  );
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function png(channels: 1 | 2 | 3 | 4, pixels: number[][]): Uint8Array {
  return encode({
    width: pixels.length,
    height: 1,
    data: new Uint8Array(pixels.flat()),
    channels,
    depth: 8,
  });
}

describe("PngEditingTransformer channel handling", () => {
  it("repacks an RGB (3-channel) PNG without throwing (#246)", async () => {
    // WHY: dedicated-server worlds (SavesLocal) contain RGB PNGs; this used to throw `RangeError: wrong data size` on encode.
    const out = await processBytes(
      "biomes.png",
      png(3, [
        [0, 64, 0],
        [255, 168, 0],
      ]),
    );
    const decoded = decode(out);
    expect(decoded.channels).toBe(4);
    expect(Array.from(decoded.data)).toEqual([0, 64, 0, 255, 255, 168, 0, 255]);
  });

  it("expands a grayscale (1-channel) PNG to RGBA", async () => {
    const out = await processBytes("biomes.png", png(1, [[7], [200]]));
    const decoded = decode(out);
    expect(decoded.channels).toBe(4);
    expect(Array.from(decoded.data)).toEqual([
      7, 7, 7, 255, 200, 200, 200, 255,
    ]);
  });

  it("keeps splat3 semantics for RGB input: black transparent, road opaque", async () => {
    const out = await processBytes(
      "splat3_processed.png",
      png(3, [
        [0, 0, 0],
        [255, 0, 0],
      ]),
    );
    const decoded = decode(out);
    expect(decoded.channels).toBe(4);
    expect(Array.from(decoded.data)).toEqual([0, 0, 0, 0, 255, 0, 0, 255]);
  });

  it("keeps RGBA input unchanged apart from the documented edits", async () => {
    const out = await processBytes(
      "biomes.png",
      png(4, [
        [1, 2, 3, 255],
        [4, 5, 6, 255],
      ]),
    );
    const decoded = decode(out);
    expect(decoded.channels).toBe(4);
    expect(Array.from(decoded.data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });
});

function singleRowPng(
  image: Pick<ImageData, "width" | "channels" | "depth" | "palette">,
  data: Uint8Array | Uint16Array,
): Uint8Array {
  return encode({ ...image, height: 1, data });
}

/** Insert a tRNS chunk after IHDR, because fast-png encodes it only for palettes. */
function withTrns(src: Uint8Array, samples: number[]): Uint8Array {
  const ihdrEnd = 8 + 12 + 13;
  const chunk = new Uint8Array(12 + samples.length * 2);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, samples.length * 2);
  chunk.set(new TextEncoder().encode("tRNS"), 4);
  samples.forEach((v, i) => {
    view.setUint16(8 + i * 2, v);
  });
  // WHY: the CRC is left zero because fast-png does not check it by default.
  const out = new Uint8Array(src.length + chunk.length);
  out.set(src.subarray(0, ihdrEnd));
  out.set(chunk, ihdrEnd);
  out.set(src.subarray(ihdrEnd), ihdrEnd + chunk.length);
  return out;
}

async function processToPixels(
  name: WorldFileName,
  bytes: Uint8Array,
): Promise<number[][]> {
  const { channels, depth, data } = decode(await processBytes(name, bytes));
  expect({ channels, depth }).toEqual({ channels: 4, depth: 8 });
  return Array.from({ length: data.length / 4 }, (_, i) =>
    Array.from(data.subarray(i * 4, i * 4 + 4)),
  );
}

describe("PNG color types (#248)", () => {
  const palette = [
    [255, 228, 119],
    [186, 0, 255],
    [0, 64, 0],
  ];

  it.each([
    { depth: 8, data: [0, 1, 2] },
    { depth: 4, data: [0x01, 0x20] },
    { depth: 2, data: [0b00_01_10_00] },
  ] as const)(
    "resolves palette colors of a $depth-bit indexed PNG",
    async ({ depth, data }) => {
      const src = singleRowPng(
        { width: 3, channels: 1, depth, palette },
        new Uint8Array(data),
      );
      expect(await processToPixels("biomes.png", src)).toEqual([
        [255, 228, 119, 255],
        [186, 0, 255, 255],
        [0, 64, 0, 255],
      ]);
    },
  );

  it("skips the padding bits at the end of each row of a 1-bit indexed PNG", async () => {
    const src = encode({
      width: 3,
      height: 2,
      channels: 1,
      depth: 1,
      palette: palette.slice(0, 2),
      data: new Uint8Array([0b010_00000, 0b101_00000]),
    });
    const a = [255, 228, 119, 255];
    const b = [186, 0, 255, 255];
    expect(await processToPixels("biomes.png", src)).toEqual([
      a,
      b,
      a,
      b,
      a,
      b,
    ]);
  });

  it("keeps the alpha of palette entries", async () => {
    const src = singleRowPng(
      {
        width: 3,
        channels: 1,
        depth: 8,
        palette: [
          [1, 2, 3, 0],
          [4, 5, 6, 128],
          [7, 8, 9, 255],
        ],
      },
      new Uint8Array([0, 1, 2]),
    );
    expect(await processToPixels("biomes.png", src)).toEqual([
      [1, 2, 3, 0],
      [4, 5, 6, 128],
      [7, 8, 9, 255],
    ]);
  });

  it("renders out-of-range palette indexes as opaque black", async () => {
    const src = singleRowPng(
      { width: 3, channels: 1, depth: 4, palette },
      new Uint8Array([0x03, 0xf0]),
    );
    expect(await processToPixels("biomes.png", src)).toEqual([
      [255, 228, 119, 255],
      [0, 0, 0, 255],
      [0, 0, 0, 255],
    ]);
  });

  it("applies the splat4 edits to palette colors, not to indexes", async () => {
    const src = singleRowPng(
      {
        width: 3,
        channels: 1,
        depth: 4,
        palette: [
          [0, 255, 0],
          [0, 0, 0],
          [0, 0, 29],
        ],
      },
      new Uint8Array([0x01, 0x20]),
    );
    expect(await processToPixels("splat4.png", src)).toEqual([
      [0, 0, 255, 255],
      [0, 0, 0, 0],
      [0, 29, 255, 255],
    ]);
  });

  it.each([
    { depth: 1, data: [0b01_000000], expected: [0, 255] },
    { depth: 2, data: [0b00_01_10_11], expected: [0, 85, 170, 255] },
    { depth: 4, data: [0x01, 0x8f], expected: [0, 17, 136, 255] },
  ] as const)(
    "scales $depth-bit grayscale to 0-255",
    async ({ depth, data, expected }) => {
      const src = singleRowPng(
        { width: expected.length, channels: 1, depth },
        new Uint8Array(data),
      );
      expect(await processToPixels("biomes.png", src)).toEqual(
        expected.map((v) => [v, v, v, 255]),
      );
    },
  );

  it.each([
    { depth: 4, data: new Uint8Array([0x01, 0x20]), gray: [0, 17, 34] },
    { depth: 8, data: new Uint8Array([0, 1, 2]), gray: [0, 1, 2] },
  ] as const)(
    "makes the tRNS color of $depth-bit grayscale transparent, ignoring excess bits",
    async ({ depth, data, gray }) => {
      const src = withTrns(
        singleRowPng({ width: 3, channels: 1, depth }, data),
        [0xff01],
      );
      expect(await processToPixels("biomes.png", src)).toEqual(
        gray.map((v, i) => [v, v, v, i === 1 ? 0 : 255]),
      );
    },
  );

  it("makes only the pixels matching every tRNS sample of RGB transparent", async () => {
    const src = withTrns(
      png(3, [
        [10, 20, 30],
        [10, 20, 31],
        [11, 20, 30],
      ]),
      [10, 20, 30],
    );
    expect(await processToPixels("biomes.png", src)).toEqual([
      [10, 20, 30, 0],
      [10, 20, 31, 255],
      [11, 20, 30, 255],
    ]);
  });

  it.each([
    {
      name: "grayscale",
      channels: 1,
      data: [0x1234, 0x1235, 0xff00],
      trns: [0x1234],
      expected: [
        [0x12, 0x12, 0x12, 0],
        [0x12, 0x12, 0x12, 255],
        [0xff, 0xff, 0xff, 255],
      ],
    },
    {
      name: "RGB",
      channels: 3,
      data: [0x0102, 0x0304, 0x0506, 0x0102, 0x0304, 0x0507, 0, 0, 0],
      trns: [0x0102, 0x0304, 0x0506],
      expected: [
        [1, 3, 5, 0],
        [1, 3, 5, 255],
        [0, 0, 0, 255],
      ],
    },
  ])(
    "compares the tRNS color of 16-bit $name at full depth",
    async ({ channels, data, trns, expected }) => {
      const src = withTrns(
        singleRowPng({ width: 3, channels, depth: 16 }, new Uint16Array(data)),
        trns,
      );
      expect(await processToPixels("biomes.png", src)).toEqual(expected);
    },
  );

  it("ignores the suggested palette of an RGB PNG", async () => {
    const src = singleRowPng(
      { width: 3, channels: 3, depth: 8, palette },
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
    );
    expect(await processToPixels("biomes.png", src)).toEqual([
      [1, 2, 3, 255],
      [4, 5, 6, 255],
      [7, 8, 9, 255],
    ]);
  });
});

describe("preferred world files", () => {
  it("drops unknown files and files whose processed version is present", () => {
    expect(
      filterWorldFileNames([
        "splat3.png",
        "splat3_processed.png",
        "splat4.png",
        "biomes.png",
        "readme.txt",
      ]),
    ).toEqual(["splat3_processed.png", "splat4.png", "biomes.png"]);
  });

  it("finds a preferred file only when it is present", () => {
    expect(
      hasPreferWorldFileNameIn("splat3.png", ["splat3_processed.png"]),
    ).toBe(true);
    expect(hasPreferWorldFileNameIn("splat3.png", ["splat3.png"])).toBe(false);
    expect(hasPreferWorldFileNameIn("biomes.png", ["biomes.png"])).toBe(false);
  });
});
