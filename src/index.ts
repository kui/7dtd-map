import * as copyButton from "./lib/ui/copy-button.ts";
import * as presetButton from "./lib/ui/preset-button.ts";
import * as dialogButtons from "./lib/ui/dialog-buttons.ts";
import * as syncOutput from "./lib/ui/sync-output.ts";
import * as rememberValue from "./lib/ui/remember-value.ts";
import { bindResetButton } from "./index/reset-display-settings.ts";
import { bindPrefabSignToggleButton } from "./index/prefab-sign-toggle.ts";
import * as minMaxInputs from "./lib/ui/min-max-inputs.ts";
import { LabelHandler } from "./lib/label-handler.ts";
import type {
  DistrictColors,
  GlyphMarker,
  HighlightedPrefab,
  PrefabAddedVersions,
  PrefabDensityScores,
  PrefabDifficulties,
  PrefabMeshSizes,
} from "./types/7dtdmap.ts";
import { component, downloadCanvasPng } from "./lib/dom-utils.ts";
import {
  escapeHtml,
  fetchJson,
  humanreadableDistance,
  printError,
} from "./lib/utils.ts";
import { showGameVersion } from "./lib/game-version.ts";

import { DialogHandler } from "./index/dialog-handler.ts";
import { DtmHandler } from "./index/dtm-handler.ts";
import { PrefabsHandler } from "./index/prefabs-handler.ts";
import { CanvasCursorInput } from "./index/canvas-cursor-input.ts";
import { CursorStore } from "./index/cursor-store.ts";
import { PrefabHighlightHandler } from "./index/prefab-highlight-handler.ts";
import { CursorCoordsDisplayHandler } from "./index/cursor-coords-display-handler.ts";
import { PrefabTooltipHandler } from "./index/prefab-tooltip-handler.ts";
import { PrefabTooltipController } from "./lib/prefab-tooltip.ts";
import { MarkerHandler } from "./index/marker-handler.ts";
import { MarkerStore } from "./index/marker-store.ts";
import { MarkerCoordsDisplayHandler } from "./index/marker-coords-display-handler.ts";
import { MarkerJumpHandler } from "./index/marker-jump-handler.ts";
import { MapHighlight } from "./index/map-highlight.ts";
import { FileHandler } from "./index/file-handler.ts";
import { MapCanvasHandler } from "./index/map-canvas-handler.ts";
import { DndHandler } from "./index/dnd-handler.ts";
import { TerrainViewer } from "./index/terrain-viewer.ts";
import { BundledMapHandler } from "./index/bundled-map-handler.ts";
import { MapInfoHandler } from "./index/map-info-handler.ts";

import { initMapStorage } from "./lib/map-storage.ts";
import { PrefabInspectorHandler } from "./index/prefab-inspector-handler.ts";
import { installPrefabLinkTooltip } from "./lib/prefab-link-tooltip.ts";

// WHY: fetched once and shared via Promise so multiple handlers awaiting the same JSON do not issue duplicate requests.
const prefabMeshSizes: Promise<PrefabMeshSizes> = fetchJson(
  "prefab-mesh-sizes.json",
);
const prefabDifficulties: Promise<PrefabDifficulties> = fetchJson(
  "prefab-difficulties.json",
);
const prefabAddedVersions: Promise<PrefabAddedVersions> = fetchJson(
  "prefab-added-versions.json",
);
const districtColors: Promise<DistrictColors> = fetchJson(
  "district-colors.json",
);
const prefabDensityScores: Promise<PrefabDensityScores> = fetchJson(
  "prefab-density-scores.json",
);
const signGlyphMarker: Promise<GlyphMarker> = fetchJson(
  "heavy-ballot-x-path.json",
);
const flagGlyphMarker: Promise<GlyphMarker> = fetchJson(
  "triangular-flag-path.json",
);

function main() {
  showGameVersion(component("game-version")).catch(printError);

  initMapStorage();
  // WHY: restore stored input values first so downstream init steps and handlers observe the restored state instead of HTML defaults.
  rememberValue.init();
  presetButton.init();
  copyButton.init();
  syncOutput.init();
  dialogButtons.init();
  minMaxInputs.init();

  bindResetButton(component("reset-remembered", HTMLButtonElement));
  bindPrefabSignToggleButton(
    component("toggle-prefab-sign", HTMLButtonElement),
  );

  component("download").addEventListener("click", () => {
    const mapName = component("map-name", HTMLInputElement).value || "7dtd-map";
    downloadCanvasPng(`${mapName}.png`, component("map", HTMLCanvasElement));
  });

  const dialogHandler = new DialogHandler({
    dialog: component("dialog", HTMLDialogElement),
    processingFiles: component("processing-files", HTMLUListElement),
    errorMessage: component("error-message", HTMLElement),
  });
  const dndHandler = new DndHandler(
    // WHY: body can be shorter than the window; the area below it belongs to the root element.
    { dragovered: document.documentElement },
    dialogHandler,
    () => fileHandler.isProcessing,
  );
  const bundledMapHandler = new BundledMapHandler({
    select: component("bundled-map-select", HTMLSelectElement),
  });
  const fileHandler = new FileHandler(
    {
      files: component("files", HTMLInputElement),
      clearMap: component("clear-map", HTMLButtonElement),
      mapName: component("map-name", HTMLInputElement),
    },
    dialogHandler,
    () => new Worker("worker/file-processor.js"),
    dndHandler,
    bundledMapHandler,
  );
  const labelHandler = new LabelHandler(
    { language: component("label-lang", HTMLSelectElement) },
    "labels",
    navigator.languages,
  );
  const dtmHandler = new DtmHandler(
    () => new Worker("worker/dtm.js"),
    fileHandler,
  );
  const markerStore = new MarkerStore();
  new MarkerHandler(
    {
      canvas: component("map", HTMLCanvasElement),
      resetMarker: component("reset-mark", HTMLButtonElement),
    },
    dtmHandler,
    fileHandler,
    markerStore,
  );
  const prefabsHandler = new PrefabsHandler(
    {
      status: component("prefabs-status", HTMLElement),
      minTier: component("min-tier", HTMLInputElement),
      maxTier: component("max-tier", HTMLInputElement),
      prefabFilter: component("prefab-filter", HTMLInputElement),
      blockFilter: component("block-filter", HTMLInputElement),
      minMatchedBlockCount: component(
        "min-matched-block-count",
        HTMLInputElement,
      ),
      preExcludes: Array.from(
        component("prefab-pre-filters").querySelectorAll(
          "input[type=checkbox]",
        ),
      ),
      onlyNew: component("only-new-prefabs", HTMLInputElement),
    },
    new Worker("worker/prefabs-filter.js"),
    markerStore,
    labelHandler,
    fileHandler,
    prefabMeshSizes,
  );
  const mapHighlight = new MapHighlight(
    component("map-highlight", HTMLElement),
  );
  new MarkerJumpHandler(
    {
      jump: component("jump-to-mark", HTMLButtonElement),
      row: component("flag-row", HTMLTableRowElement),
      canvas: component("map", HTMLCanvasElement),
    },
    dtmHandler,
    markerStore,
    mapHighlight,
  );
  new MarkerCoordsDisplayHandler(
    {
      output: component("mark-coods", HTMLElement),
      prefab: component("mark-prefab", HTMLElement),
    },
    markerStore,
    dtmHandler,
    prefabsHandler,
    labelHandler,
    prefabDifficulties,
  );
  new MapInfoHandler(
    {
      mapInfoShow: component("map-info-show", HTMLButtonElement),
      mapInfoTable: component("map-info-table", HTMLTableElement),
    },
    fileHandler,
  );
  // WHY: never appended to the DOM. The worker draws the sign/marker-free composite into it and the terrain viewer samples the placeholder as its texture.
  const mapCompositeCanvas = document.createElement("canvas");
  new MapCanvasHandler(
    {
      canvas: component("map", HTMLCanvasElement),
      compositeCanvas: mapCompositeCanvas,
      biomesAlpha: component("biomes-alpha", HTMLInputElement),
      splat3Alpha: component("splat3-alpha", HTMLInputElement),
      splat4Alpha: component("splat4-alpha", HTMLInputElement),
      radAlpha: component("rad-alpha", HTMLInputElement),
      prefabSignSize: component("prefab-sign-size", HTMLInputElement),
      prefabSignAlpha: component("prefab-sign-alpha", HTMLInputElement),
      prefabFootprintAlpha: component(
        "prefab-footprint-alpha",
        HTMLInputElement,
      ),
      spawnPointAlpha: component("spawn-point-alpha", HTMLInputElement),
      brightness: component("brightness", HTMLInputElement),
      scale: component("scale", HTMLInputElement),
    },
    new Worker("worker/map-renderer.js"),
    prefabsHandler,
    markerStore,
    fileHandler,
  );
  // WHY: one controller owns the shared #prefab-tooltip DOM for both the 2D map hover and the terrain viewer hover.
  const prefabTooltipController = new PrefabTooltipController(
    component("prefab-tooltip", HTMLElement),
    labelHandler,
    prefabDifficulties,
    prefabAddedVersions,
  );
  new TerrainViewer(
    {
      dialog: component("terrain-viewer-dialog", HTMLDialogElement),
      output: component("terrain-viewer", HTMLCanvasElement),
      texture: mapCompositeCanvas,
      show: component("terrain-viewer-show", HTMLButtonElement),
      close: component("terrain-viewer-close", HTMLButtonElement),
      hud: component("terrarian-viewer-hud"),
      helpToggle: component("terrain-viewer-help-toggle", HTMLInputElement),
      signSize: component("prefab-sign-size", HTMLInputElement),
      signAlpha: component("prefab-sign-alpha", HTMLInputElement),
      footprintAlpha: component("prefab-footprint-alpha", HTMLInputElement),
    },
    dtmHandler,
    prefabsHandler,
    markerStore,
    prefabMeshSizes,
    signGlyphMarker,
    flagGlyphMarker,
    districtColors,
    prefabDensityScores,
    prefabTooltipController,
  );
  const prefabsList = component("prefabs-list", HTMLElement);
  prefabsHandler.addFilterHeaderListener(() => {
    prefabsList.replaceChildren();
  });
  prefabsHandler.addFilterChunkListener(({ prefabs }) => {
    for (const p of prefabs) prefabsList.appendChild(prefabLi(p));
  });
  new PrefabHighlightHandler(
    {
      list: component("prefabs-list", HTMLElement),
      canvas: component("map", HTMLCanvasElement),
    },
    dtmHandler,
    prefabsHandler,
    prefabMeshSizes,
    mapHighlight,
  );
  const cursorStore = new CursorStore();
  new CanvasCursorInput(
    { canvas: component("map", HTMLCanvasElement) },
    dtmHandler,
    cursorStore,
  );
  new CursorCoordsDisplayHandler(
    { output: component("cursor-coods", HTMLElement) },
    cursorStore,
    dtmHandler,
  );
  new PrefabTooltipHandler(
    {
      canvas: component("map", HTMLCanvasElement),
    },
    cursorStore,
    prefabsHandler,
    dtmHandler,
    prefabMeshSizes,
    prefabTooltipController,
  );
  new PrefabInspectorHandler(
    {
      show: component("prefab-inspector-show", HTMLButtonElement),
      count: component("prefab-inspector-count"),
      detailCounts: {
        0: {
          inMap: component("prefab-inspector-tier-0-inmap-count"),
          defined: component("prefab-inspector-tier-0-defined-count"),
        },
        1: {
          inMap: component("prefab-inspector-tier-1-inmap-count"),
          defined: component("prefab-inspector-tier-1-defined-count"),
        },
        2: {
          inMap: component("prefab-inspector-tier-2-inmap-count"),
          defined: component("prefab-inspector-tier-2-defined-count"),
        },
        3: {
          inMap: component("prefab-inspector-tier-3-inmap-count"),
          defined: component("prefab-inspector-tier-3-defined-count"),
        },
        4: {
          inMap: component("prefab-inspector-tier-4-inmap-count"),
          defined: component("prefab-inspector-tier-4-defined-count"),
        },
        5: {
          inMap: component("prefab-inspector-tier-5-inmap-count"),
          defined: component("prefab-inspector-tier-5-defined-count"),
        },
        total: {
          inMap: component("prefab-inspector-total-inmap-count"),
          defined: component("prefab-inspector-total-defined-count"),
        },
      },
      newVersion: component("prefab-inspector-new-version"),
      newCounts: {
        inMap: component("prefab-inspector-new-inmap-count"),
        defined: component("prefab-inspector-new-defined-count"),
      },
      missings: component("prefab-inspector-missings", HTMLOListElement),
    },
    labelHandler,
    prefabDifficulties,
    prefabAddedVersions,
    () => fetchJson("prefabs/index.json"),
  );

  installPrefabLinkTooltip({
    tooltip: component("prefab-link-tooltip", HTMLElement),
    image: component("prefab-link-tooltip-image", HTMLImageElement),
  });

  fileHandler.initialize().catch(printError);
}

function prefabLi(prefab: HighlightedPrefab) {
  const li = document.createElement("li");
  li.dataset["name"] = prefab.name;
  li.dataset["x"] = prefab.x.toString();
  li.dataset["z"] = prefab.z.toString();
  li.dataset["rotation"] = (prefab.rotation ?? 0).toString();
  const safeName = escapeHtml(prefab.name);
  li.innerHTML = [
    `<button data-jump-to-map title="Scroll the map to this prefab" aria-label="Scroll the map to this prefab">⌖</button>`,
    `<button data-input-prefab-filter="${safeName}" title="Filter with this prefab name" aria-label="Filter with this prefab name">▽</button>`,
    ...(prefab.distance ? [`${humanreadableDistance(prefab.distance)},`] : []),
    ...(prefab.difficulty
      ? [
          `<span title="Difficulty Tier ${prefab.difficulty.toString()}" class="prefab-difficulty-${prefab.difficulty.toString()}">`,
          `  💀${prefab.difficulty.toString()}`,
          `</span>`,
        ]
      : []),
    ...(prefab.isAddedInLatestVersion
      ? [
          `<span title="Added in v${escapeHtml(
            prefab.addedVersion ?? "",
          )}" class="new-badge">🆕</span>`,
        ]
      : []),
    `<a href="prefabs/${safeName}.html" target="_blank">`,
    prefab.highlightedLabel ?? "-",
    "/",
    `<small>${prefab.highlightedName ?? safeName}</small>`,
    "</a>",
    `(${prefab.x.toString()}, ${prefab.z.toString()})`,
  ].join(" ");
  if (prefab.matchedBlocks && prefab.matchedBlocks.length > 0) {
    const blocksUl = document.createElement("ul");
    prefab.matchedBlocks.forEach((block) => {
      if (block.count === undefined) return;
      const blockLi = document.createElement("li");
      const safeBlockName = escapeHtml(block.name);
      blockLi.innerHTML = [
        `<button data-input-block-filter="${safeBlockName}" title="Filter with this block name" aria-label="Filter with this block name">▽</button>`,
        `${block.count.toString()}x`,
        block.highlightedLabel,
        `<small>${block.highlightedName}</small>`,
      ].join(" ");
      blocksUl.appendChild(blockLi);
    });
    if (
      prefab.matchedBlockTypeCount !== undefined &&
      prefab.matchedBlocks.length < prefab.matchedBlockTypeCount
    ) {
      const moreLi = document.createElement("li");
      const more = prefab.matchedBlockTypeCount - prefab.matchedBlocks.length;
      moreLi.textContent = `… and ${more.toString()} more block types`;
      blocksUl.appendChild(moreLi);
    }
    li.appendChild(blocksUl);
  }
  return li;
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
