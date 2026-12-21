import { readFile } from "node:fs/promises";
import { parse as parseXml } from "@libs/xml";
import { isTriple } from "../../../lib/type-guards.ts";
import { isRecord, toArray } from "../utils.ts";

export interface District {
  name: string;
  /** RGB triplet as `[r, g, b]` where each channel is a float in `[0, 1]`, matching the raw values in `rwgmixer.xml`. */
  previewColor: [number, number, number] | null;
}

interface RawProperty {
  "@name": string;
  "@value": string;
}

interface RawDistrict {
  "@name": string;
  property?: RawProperty | RawProperty[];
}

interface RawRwgmixerXml {
  rwgmixer: { district: RawDistrict | RawDistrict[] };
}

function parsePreviewColor(raw: string): [number, number, number] {
  const parts = raw.split(",").map((s) => parseFloat(s.trim()));
  if (!isTriple(parts) || !parts.every((n) => Number.isFinite(n))) {
    throw new Error(`Invalid preview_color: ${raw}`);
  }
  return parts;
}

function isRawProperty(v: unknown): v is RawProperty {
  return (
    isRecord(v) &&
    typeof v["@name"] === "string" &&
    typeof v["@value"] === "string"
  );
}

function isRawDistrict(v: unknown): v is RawDistrict {
  return (
    isRecord(v) &&
    typeof v["@name"] === "string" &&
    v["@name"] !== "" &&
    (v["property"] === undefined || isOneOrMany(v["property"], isRawProperty))
  );
}

function isRawRwgmixerXml(v: unknown): v is RawRwgmixerXml {
  return (
    isRecord(v) &&
    isRecord(v["rwgmixer"]) &&
    isOneOrMany(v["rwgmixer"]["district"], isRawDistrict)
  );
}

function isOneOrMany<T>(
  v: unknown,
  isItem: (item: unknown) => item is T,
): v is T | T[] {
  return Array.isArray(v) ? v.every(isItem) : isItem(v);
}

/**
 * Parses `rwgmixer.xml`, which lists districts as
 * `<district name="X">...<property name="preview_color" value="r,g,b"/>...</district>`
 * siblings under the root `<rwgmixer>` element. Districts without a
 * `preview_color` are still returned with `previewColor = null` so
 * callers can decide whether to fall back to a default.
 */
export async function parseRwgmixerXml(fileName: string): Promise<District[]> {
  const parsed = parseXml(await readFile(fileName, "utf8"));
  if (!isRawRwgmixerXml(parsed)) {
    throw new Error(`Unexpected structure in ${fileName}`);
  }
  return toArray(parsed.rwgmixer.district).map((d) => {
    const color = toArray(d.property).find(
      (p) => p["@name"] === "preview_color",
    );
    return {
      name: d["@name"],
      previewColor: color ? parsePreviewColor(color["@value"]) : null,
    };
  });
}
