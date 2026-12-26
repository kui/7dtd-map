import type { DtmHandler } from "../index/dtm-handler.ts";
import { MarkerCoordsDisplayHandler } from "../index/marker-coords-display-handler.ts";
import { MarkerStore } from "../index/marker-store.ts";
import type { PrefabsHandler } from "../index/prefabs-handler.ts";
import type { PrefabHitIndex } from "../lib/prefab-hit-index.ts";
import { gameCoords } from "../lib/utils.ts";
import type { LabelHandler } from "../lib/label-handler.ts";
import { expect, it } from "vitest";
import { FakeLabelHandler, flush } from "./fake-label-handler.ts";

function setup() {
  const output = { textContent: "" };
  const prefab = { textContent: "", innerHTML: "" };
  const markerStore = new MarkerStore();
  const labels = new FakeLabelHandler();
  const prefabsHandler: Pick<PrefabsHandler, "addPrefabHitIndexListener"> = {
    addPrefabHitIndexListener: (fn) => {
      const find = () => ({ name: "house", x: 0, z: 0 });
      fn({ index: { find } as unknown as PrefabHitIndex });
    },
  };
  new MarkerCoordsDisplayHandler(
    {
      output: output as HTMLElement,
      prefab: prefab as HTMLElement,
    },
    markerStore,
    { getElevation: () => Promise.resolve(60) } as unknown as DtmHandler,
    prefabsHandler as PrefabsHandler,
    labels as unknown as LabelHandler,
    Promise.resolve({}),
  );
  return { labels, markerStore, prefab };
}

const COORDS = gameCoords({ x: 1, z: 2 });

it("shows the prefab name in the newly selected language", async () => {
  const { labels, markerStore, prefab } = setup();
  labels.load("english", { house: "House" });
  labels.load("german", { house: "Haus" });
  await markerStore.set(COORDS);
  await flush();
  expect(prefab.innerHTML).toContain("House / ");

  labels.change("german");
  await flush();
  expect(prefab.innerHTML).toContain("Haus / ");
});

it("drops labels that arrive after another language is selected", async () => {
  const { labels, markerStore, prefab } = setup();
  labels.change("french");
  await markerStore.set(COORDS);
  await flush();

  labels.change("italian");
  labels.load("italian", { house: "Casa" });
  await flush();
  labels.load("french", { house: "Maison" });
  await flush();
  expect(prefab.innerHTML).toContain("Casa / ");
});
