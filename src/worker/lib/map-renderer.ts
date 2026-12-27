import type {
  DistrictColors,
  GameCoords,
  GameMapSize,
  GlyphMarker,
  LayeredGlyphMarker,
  Prefab,
  PrefabDensityScores,
  PrefabMeshSizes,
  SpawnPoint,
} from "../../types/7dtdmap.ts";
import { throttledInvoker } from "../../lib/throttled-invoker.ts";
import { gameMapSize } from "../../lib/utils.ts";
import { CacheHolder } from "../../lib/cache-holder.ts";
import * as storage from "../../lib/storage.ts";
import * as mapFiles from "../../../lib/map-files.ts";
import {
  buildGlyphSprite,
  buildLayeredGlyphSprite,
} from "../../lib/glyph-sprite.ts";
import {
  GLYPH_MARKER_FONT_SIZE,
  GLYPH_MARKER_VIEWPORT,
} from "../../../lib/glyph-marker.ts";
import {
  buildTileIndex,
  footprintColorHex,
  type TileIndex,
} from "../../lib/footprint-color.ts";
import {
  FOOTPRINT_OUTLINE_COLOR,
  footprintOutlineRect,
  footprintOutlineWidth,
} from "./footprint-outline.ts";

export default class MapRenderer {
  brightness = "100%";
  markerCoords: GameCoords | null = null;
  scale = 0.1;
  filteredPrefabs: Prefab[] = [];
  /**
   * Full decoration list straight from `prefabs.xml`. Drives the
   * footprint overlay and tile-district lookup regardless of the
   * filter state.
   */
  allPrefabs: Prefab[] = [];
  /**
   * Cache of the tile index keyed by the most recent `allPrefabs`
   * reference so the index is rebuilt only when the upstream array
   * changes.
   */
  #tileIndex: { source: Prefab[]; index: TileIndex } | null = null;
  #meshSizesHolder: CacheHolder<PrefabMeshSizes>;
  #densityScoresHolder: CacheHolder<PrefabDensityScores>;
  #districtColorsHolder: CacheHolder<DistrictColors>;
  /** On-screen glyph size in output pixels, independent of the map scale. */
  prefabSignSize = 20;
  prefabSignAlpha = 1;
  prefabFootprintAlpha = 1;
  biomesAlpha = 1;
  splat3Alpha = 1;
  splat4Alpha = 1;
  radAlpha = 1;
  spawnPoints: SpawnPoint[] = [];
  spawnPointAlpha = 0;

  canvas: OffscreenCanvas;
  /**
   * Mirror of the sign/marker-free composite, kept for the terrain
   * viewer which samples its placeholder canvas element as a texture.
   */
  compositeCanvas: OffscreenCanvas | null = null;
  #signPath2D: Path2D;
  #signAnchor: GlyphMarker["anchor"];
  #markPath2D: Path2D;
  #markAnchor: GlyphMarker["anchor"];
  #spawnPointMarker: LayeredGlyphMarker;

  #nativeSizes = new Map<
    mapFiles.MapFileName,
    { width: number; height: number }
  >();

  /**
   * Composited base map (layers, brightness, per-layer alpha, footprint
   * overlay) cached so sign/marker-only updates can skip recompositing.
   */
  #composite: OffscreenCanvas | null = null;
  #compositeKey: string | null = null;
  /**
   * Reference identity of the `allPrefabs` array that produced the
   * cached composite. Bumped implicitly when the upstream array is
   * replaced.
   */
  #compositeAllPrefabs: Prefab[] | null = null;
  /** Bumped whenever a source image is invalidated to invalidate the composite. */
  #generation = 0;

  constructor(
    canvas: OffscreenCanvas,
    signMarker: GlyphMarker,
    markMarker: GlyphMarker,
    spawnPointMarker: LayeredGlyphMarker,
    fetchMeshSizes: () => Promise<PrefabMeshSizes>,
    fetchDensityScores: () => Promise<PrefabDensityScores>,
    fetchDistrictColors: () => Promise<DistrictColors>,
  ) {
    this.canvas = canvas;
    this.#signPath2D = new Path2D(signMarker.d);
    this.#signAnchor = signMarker.anchor;
    this.#markPath2D = new Path2D(markMarker.d);
    this.#markAnchor = markMarker.anchor;
    this.#spawnPointMarker = spawnPointMarker;
    // WHY: static tables are fetched on demand inside the worker, mirroring PrefabFilter's CacheHolder usage. The deconstructor is a no-op because nothing here owns external resources.
    const noop = () => {};
    this.#meshSizesHolder = new CacheHolder(fetchMeshSizes, noop);
    this.#densityScoresHolder = new CacheHolder(fetchDensityScores, noop);
    this.#districtColorsHolder = new CacheHolder(fetchDistrictColors, noop);
  }

  set invalidate(
    fileNames: ("biomes.png" | "splat3.png" | "splat4.png" | "radiation.png")[],
  ) {
    for (const fileName of fileNames) {
      this.#nativeSizes.delete(fileName);
    }
    this.#generation++;
  }

  update = throttledInvoker(async () => {
    console.log("MapUpdate");
    console.time("MapUpdate");
    await this.#updateImmediately();
    console.timeEnd("MapUpdate");
  });

  async #updateImmediately(): Promise<void> {
    const tables = Promise.all([
      this.#meshSizesHolder.get(),
      this.#districtColorsHolder.get(),
      this.#densityScoresHolder.get(),
    ]);
    // WHY: a slow request must not hold up a load, and a failed one must not keep a removed map on the canvas.
    await Promise.allSettled([tables]);

    await storage.withWorkspaceLock("shared", () => this.#draw(tables));
  }

  /** Needs the workspace lock, so that the sizes and the pixels are of one map. */
  async #draw(
    tables: Promise<[PrefabMeshSizes, DistrictColors, PrefabDensityScores]>,
  ): Promise<void> {
    const sizes = await Promise.all(
      mapFiles.MAP_IMAGE_FILE_NAMES.map((f) => this.#nativeSize(f)),
    );
    const { width, height } = mapSize(...sizes);
    if (width === 0 || height === 0) {
      this.canvas.width = 1;
      this.canvas.height = 1;
      // WHY: this path skips #composeBase, so the mirror must be cleared here or the previous map would linger in the terrain viewer.
      if (this.compositeCanvas) {
        this.compositeCanvas.width = 1;
        this.compositeCanvas.height = 1;
      }
      return;
    }

    const [meshSizes, districtColors, densityScores] = await tables;
    // WHY: the signs and markers must match the composite even if the scale changes while it is drawn.
    const { scale } = this;
    const base = await this.#composeBase(
      width,
      height,
      scale,
      meshSizes,
      densityScores,
      districtColors,
    );
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("Failed to get 2d context");

    // WHY: resizing clears the visible canvas, so an await between here and the redraw would flash it blank.
    this.canvas.width = base.width;
    this.canvas.height = base.height;
    context.imageSmoothingEnabled = false;
    context.drawImage(base, 0, 0);

    // WHY: sign and marker overlays sit on top of the cached composite and are redrawn every paint so filter and flag interactions stay responsive.
    context.save();
    context.scale(scale, scale);
    if (this.prefabSignAlpha > 0) {
      context.globalAlpha = this.prefabSignAlpha;
      this.#drawPrefabSigns(context, width, height, scale, meshSizes);
    }
    if (this.spawnPointAlpha > 0) {
      context.globalAlpha = this.spawnPointAlpha;
      this.#drawSpawnPoints(context, width, height, scale);
    }
    if (this.markerCoords) {
      context.globalAlpha = 1;
      this.#drawMark(context, width, height, scale);
    }
    context.restore();
  }

  /**
   * Draws each prefab as a rotated rectangle sized by `PrefabSize`.
   * Rendered under the ✘ marker so the filter highlight stays visible
   * on top. Mirrors the game's `PrefabPreviewManager` by skipping
   * `rwg_tile*` (the placement framework) and `part_driveway*`
   * (sub-parts that overlap their parent POI). Per-POI colour matches
   * the in-game preview, sourced from the tile that contains the POI
   * with name- and DensityScore-based modifiers applied.
   */
  #drawPrefabFootprints(
    context: OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
    allPrefabs: Prefab[],
    meshSizes: PrefabMeshSizes,
    densityScores: PrefabDensityScores,
    districtColors: DistrictColors,
  ) {
    const offsetX = width / 2;
    const offsetY = height / 2;
    // WHY: outline thickness is in game-block units because the renderer's transform scales it to canvas pixels. Drawn inset by stroke/2 below so two neighbours sharing an edge never double-stroke.
    const stroke = 8;
    const half = stroke / 2;

    const tileIndex = this.#getTileIndex(allPrefabs);

    // WHY: batch fill and stroke rects by colour into Path2D objects so each unique colour costs only one fill and one stroke draw call. A Chrome trace showed CrGpuMain tasks of 300 to 865 ms during footprint redraws with per-prefab calls, stalling the compositor.
    const fillPaths = new Map<string, Path2D>();
    const strokePaths = new Map<string, Path2D>();
    const outlinePath = new Path2D();
    const outlineWidth = footprintOutlineWidth(scale);

    for (const prefab of allPrefabs) {
      if (
        prefab.name.includes("rwg_tile") ||
        prefab.name.includes("part_driveway")
      )
        continue;
      const size = meshSizes[prefab.name];
      if (!size) continue;
      const [sx, sz] = size;
      // WHY: decoration.position is the SW corner of the rotated AABB, so rotations by 90° or 270° swap the world-aligned width and depth. The bounding box stays axis-aligned, so no canvas rotation is needed.
      const odd = ((prefab.rotation ?? 0) & 1) === 1;
      const w = odd ? sz : sx;
      const d = odd ? sx : sz;

      const cx = offsetX + prefab.x;
      // WHY: prefab vertical positions run north-positive but canvas y runs down.
      const cy = offsetY - prefab.z;

      const color = footprintColorHex(
        prefab,
        tileIndex,
        densityScores,
        districtColors,
      );

      const outline = footprintOutlineRect(
        color,
        { x: cx, y: cy - d, width: w, height: d },
        outlineWidth,
      );
      if (outline) {
        outlinePath.rect(outline.x, outline.y, outline.width, outline.height);
      }

      const fillColor = withAlpha(color, 0.5);
      let fp = fillPaths.get(fillColor);
      if (!fp) {
        fp = new Path2D();
        fillPaths.set(fillColor, fp);
      }
      fp.rect(cx, cy - d, w, d);

      // WHY: canvas strokes straddle the path, so an N-block outline would spill N/2 blocks past the prefab edge and double up where neighbours share a boundary. Inset by half the stroke so the outer edge sits on the prefab boundary. Clamp negatives for prefabs smaller than the stroke, which collapse to a point.
      const iw = Math.max(0, w - stroke);
      const id = Math.max(0, d - stroke);
      let sp = strokePaths.get(color);
      if (!sp) {
        sp = new Path2D();
        strokePaths.set(color, sp);
      }
      sp.rect(cx + half, cy - d + half, iw, id);
    }

    // WHY: drawn first so an outline spilling onto a neighbouring footprint stays under that neighbour's own colour.
    context.lineWidth = outlineWidth;
    context.strokeStyle = FOOTPRINT_OUTLINE_COLOR;
    context.stroke(outlinePath);

    for (const [fillColor, path] of fillPaths) {
      context.fillStyle = fillColor;
      context.fill(path);
    }

    context.lineWidth = stroke;
    for (const [strokeColor, path] of strokePaths) {
      context.strokeStyle = strokeColor;
      context.stroke(path);
    }
  }

  /** Cached wrapper over `buildTileIndex`. Rebuilds only when `allPrefabs` changes. */
  #getTileIndex(allPrefabs: Prefab[]): TileIndex {
    if (this.#tileIndex && this.#tileIndex.source === allPrefabs) {
      return this.#tileIndex.index;
    }
    const index = buildTileIndex(allPrefabs);
    this.#tileIndex = { source: allPrefabs, index };
    return index;
  }

  /**
   * Composite the base layers (with brightness and per-layer alpha) and the
   * footprint overlay onto a cached offscreen canvas at the current display
   * resolution. The cache is reused as long as the display size, brightness,
   * alphas, source images, and footprint inputs are unchanged, so
   * sign/marker-only updates avoid re-decoding/compositing.
   */
  async #composeBase(
    nativeWidth: number,
    nativeHeight: number,
    scale: number,
    meshSizes: PrefabMeshSizes,
    densityScores: PrefabDensityScores,
    districtColors: DistrictColors,
  ): Promise<OffscreenCanvas> {
    const width = Math.max(1, Math.round(nativeWidth * scale));
    const height = Math.max(1, Math.round(nativeHeight * scale));
    // INVARIANT: these can change during the decodes below, so the key and the drawing must both use the values read here.
    const {
      brightness,
      biomesAlpha,
      splat3Alpha,
      splat4Alpha,
      radAlpha,
      prefabFootprintAlpha,
      allPrefabs,
    } = this;
    const key = [
      width,
      height,
      scale,
      brightness,
      biomesAlpha,
      splat3Alpha,
      splat4Alpha,
      radAlpha,
      prefabFootprintAlpha,
      this.#generation,
    ].join(":");
    // WHY: the static lookup tables are pinned for the lifetime of the worker, so their reference identity is enough. allPrefabs is replaced on every prefabs.xml load and is the only input that escapes the key string.
    if (
      this.#composite &&
      this.#compositeKey === key &&
      this.#composite.width === width &&
      this.#composite.height === height &&
      this.#compositeAllPrefabs === allPrefabs
    ) {
      return this.#composite;
    }

    const [biomes, splat3, splat4, rad] = await Promise.all(
      mapFiles.MAP_IMAGE_FILE_NAMES.map((f) => this.#decode(f, width, height)),
    );

    // WHY: resizing clears the cached composite, which must stay as it was if a decode fails.
    const canvas = this.#composite ?? new OffscreenCanvas(width, height);
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Failed to get 2d context");

    try {
      context.clearRect(0, 0, width, height);
      context.filter = `brightness(${brightness})`;

      if (biomes && biomesAlpha !== 0) {
        context.globalAlpha = biomesAlpha;
        context.drawImage(biomes, 0, 0);
      }
      if (splat3 && splat3Alpha !== 0) {
        context.globalAlpha = splat3Alpha;
        context.drawImage(splat3, 0, 0);
      }
      if (splat4 && splat4Alpha !== 0) {
        context.globalAlpha = splat4Alpha;
        context.drawImage(splat4, 0, 0);
      }
      if (rad && radAlpha !== 0) {
        // WHY: radiation is drawn at full brightness so its tint stays readable on dimmed maps.
        context.filter = "none";
        context.globalAlpha = radAlpha;
        context.drawImage(rad, 0, 0);
      }
      // WHY: footprints go inside the cached composite so the brightness filter applies the same way it does to the biomes and splat layers, and so sign-only re-renders skip recomputing them.
      if (prefabFootprintAlpha > 0) {
        context.save();
        context.filter = `brightness(${brightness})`;
        context.scale(scale, scale);
        context.globalAlpha = prefabFootprintAlpha;
        this.#drawPrefabFootprints(
          context,
          nativeWidth,
          nativeHeight,
          scale,
          allPrefabs,
          meshSizes,
          densityScores,
          districtColors,
        );
        context.restore();
      }
    } finally {
      // WHY: only the composite is cached, so release the per-layer bitmaps here.
      for (const bitmap of [biomes, splat3, splat4, rad]) bitmap?.close();
    }

    this.#composite = canvas;
    this.#compositeKey = key;
    this.#compositeAllPrefabs = allPrefabs;
    // WHY: copy only on recompose to keep the mirror current because cache hits mean the composite content is unchanged.
    if (this.compositeCanvas) {
      this.compositeCanvas.width = width;
      this.compositeCanvas.height = height;
      this.compositeCanvas.getContext("2d")?.drawImage(canvas, 0, 0);
    }
    return canvas;
  }

  #drawPrefabSigns(
    context: OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
    meshSizes: PrefabMeshSizes,
  ) {
    const signSize = this.prefabSignSize;

    const pixelSize = Math.max(1, Math.round(signSize));
    const sprite = buildGlyphSprite(this.#signPath2D, pixelSize);
    const spriteCX = sprite.width / 2;
    const spriteCY = sprite.height / 2;

    const offsetX = width / 2;
    const offsetY = height / 2;

    const { x: charOffsetX, z: charOffsetY } = anchorOffset(
      this.#signAnchor,
      signSize,
    );

    // WHY: remove the active scale transform so the sprite stamps 1:1 on output pixels. globalAlpha set by the caller is unaffected by resetTransform.
    context.save();
    context.resetTransform();

    // WHY: iterate reversed so higher-order prefabs overwrite lower ones.
    for (const prefab of this.filteredPrefabs.toReversed()) {
      // WHY: decoration.position is the SW corner of the rotated AABB. Shift to the centre so the ✘ marks the middle of the footprint. Falls back to a zero offset when the mesh size is unknown.
      const meshSize = meshSizes[prefab.name];
      const odd = ((prefab.rotation ?? 0) & 1) === 1;
      const halfW = meshSize ? (odd ? meshSize[1] : meshSize[0]) / 2 : 0;
      const halfD = meshSize ? (odd ? meshSize[0] : meshSize[1]) / 2 : 0;
      const x = offsetX + prefab.x + halfW;
      // WHY: prefab vertical positions run north-positive but canvas y runs down.
      const z = offsetY - prefab.z - halfD;
      // WHY: multiply by scale to convert game-world coords to canvas pixels. The anchor offset is already in output pixels and applies after scaling.
      context.drawImage(
        sprite,
        Math.round(x * scale + charOffsetX - spriteCX),
        Math.round(z * scale + charOffsetY - spriteCY),
      );
    }

    context.restore();
  }

  #drawSpawnPoints(
    context: OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
  ) {
    const pixelSize = Math.max(1, Math.round(this.prefabSignSize));
    const sprite = buildLayeredGlyphSprite(
      this.#spawnPointMarker.layers,
      pixelSize,
    );

    context.save();
    context.resetTransform();
    for (const { x, z } of this.spawnPoints) {
      context.drawImage(
        sprite,
        Math.round((width / 2 + x) * scale - sprite.width / 2),
        Math.round((height / 2 - z) * scale - sprite.height / 2),
      );
    }
    context.restore();
  }

  #drawMark(
    context: OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
  ) {
    if (!this.markerCoords) return;

    const pixelSize = Math.max(1, Math.round(this.prefabSignSize));
    const sprite = buildGlyphSprite(this.#markPath2D, pixelSize);
    const spriteCX = sprite.width / 2;
    const spriteCY = sprite.height / 2;

    const offsetX = width / 2;
    const offsetY = height / 2;
    const { x: charOffsetX, z: charOffsetY } = anchorOffset(
      this.#markAnchor,
      this.prefabSignSize,
    );

    const x = offsetX + this.markerCoords.x;
    const z = offsetY - this.markerCoords.z;

    context.save();
    context.resetTransform();
    context.drawImage(
      sprite,
      Math.round(x * scale + charOffsetX - spriteCX),
      Math.round(z * scale + charOffsetY - spriteCY),
    );
    context.restore();
  }

  async #nativeSize(
    fileName: mapFiles.MapFileName,
  ): Promise<{ width: number; height: number } | null> {
    const cached = this.#nativeSizes.get(fileName);
    if (cached) return cached;
    const file = await this.#getFile(fileName);
    if (!file) return null;
    const size = await readPngSize(fileName, file);
    this.#nativeSizes.set(fileName, size);
    return size;
  }

  async #decode(
    fileName: mapFiles.MapFileName,
    width: number,
    height: number,
  ): Promise<ImageBitmap | null> {
    if (width <= 0 || height <= 0) return null;
    const file = await this.#getFile(fileName);
    if (!file) return null;
    console.time(`Loading image ${fileName}`);
    try {
      const result = await createImageBitmap(file, {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: "high",
      });
      console.log("Loaded image", fileName, width, height);
      return result;
    } catch (e) {
      const extra = `(size: ${file.size} bytes, type: ${file.type})`;
      throw new Error(`Failed to decode image: ${fileName} ${extra}`, {
        cause: e,
      });
    } finally {
      console.timeEnd(`Loading image ${fileName}`);
    }
  }

  async #getFile(fileName: mapFiles.MapFileName): Promise<File | null> {
    const workspace = await storage.workspaceDir();
    return workspace.get(fileName);
  }
}

/**
 * Builds an `rgba(r, g, b, a)` string from a `#rrggbb` colour. Falls
 * back to the input when the hex format is unrecognised so the
 * renderer still gets a valid CSS colour for the stroke pass.
 */
function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const r = parseInt(m[1]!, 16);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const g = parseInt(m[2]!, 16);
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const b = parseInt(m[3]!, 16);
  return `rgba(${r.toString()}, ${g.toString()}, ${b.toString()}, ${alpha.toString()})`;
}

function mapSize(
  ...sizes: ({ width: number; height: number } | null | undefined)[]
): GameMapSize {
  return gameMapSize({
    width: Math.max(0, ...sizes.map((s) => s?.width ?? 0)),
    height: Math.max(0, ...sizes.map((s) => s?.height ?? 0)),
  });
}

/**
 * The sprite stamps centred on the target coordinate, but `anchor` (a
 * point in the shared `VIEWPORT` square, see `lib/glyph-marker.ts`)
 * should land there instead. Converts the offset between the two into
 * output pixels.
 */
function anchorOffset(
  anchor: GlyphMarker["anchor"],
  targetSize: number,
): { x: number; z: number } {
  const k = targetSize / GLYPH_MARKER_FONT_SIZE;
  return {
    x: k * (GLYPH_MARKER_VIEWPORT / 2 - anchor.x),
    z: k * (GLYPH_MARKER_VIEWPORT / 2 - anchor.y),
  };
}

/** 8-byte signature + 4-byte chunk length + 4-byte `IHDR` type + 4-byte width + 4-byte height. */
const PNG_HEADER_BYTES = 24;

/**
 * Read width/height from a PNG's IHDR chunk without decoding pixels.
 * Layout: 8-byte signature, 4-byte chunk length, 4-byte "IHDR" type,
 * then 4-byte width and 4-byte height (big-endian).
 */
async function readPngSize(
  fileName: string,
  file: Blob,
): Promise<{ width: number; height: number }> {
  const header = await file.slice(0, PNG_HEADER_BYTES).arrayBuffer();
  // WHY: a truncated PNG would otherwise surface as a bare RangeError from DataView with no file name.
  if (header.byteLength < PNG_HEADER_BYTES) {
    throw new Error(
      `${fileName} is too short to be a PNG: ${file.size.toString()} bytes`,
    );
  }
  const view = new DataView(header);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
