import { PrefabInspectorHandler } from "../index/prefab-inspector-handler.ts";
import { loadPrefabsXml } from "../lib/prefabs.ts";
import type { Prefab } from "../types/7dtdmap.ts";
import type { LabelHandler } from "../lib/label-handler.ts";
import { expect, it, vi } from "vitest";
import { FakeLabelHandler, flush } from "./fake-label-handler.ts";

vi.mock(import("../lib/prefabs.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  loadPrefabsXml: vi.fn(),
}));

const counts = () => ({ inMap: { textContent: "" }, defined: {} });

function setup() {
  const doms = {
    show: new EventTarget(),
    count: { textContent: "" },
    detailCounts: {
      0: counts(),
      1: counts(),
      2: counts(),
      3: counts(),
      4: counts(),
      5: counts(),
      total: counts(),
    },
    newVersion: {},
    newCounts: counts(),
    missings: { innerHTML: "" },
  };
  const labels = new FakeLabelHandler();
  new PrefabInspectorHandler(
    doms as unknown as ConstructorParameters<typeof PrefabInspectorHandler>[0],
    labels as unknown as LabelHandler,
    Promise.resolve({}),
    Promise.resolve({ farm: "1.0" }),
    () => Promise.resolve(["farm", "house"]),
  );
  return {
    doms,
    labels,
    open: () => doms.show.dispatchEvent(new Event("click")),
  };
}

function prefabsOf(...names: string[]): Prefab[] {
  return names.map((name) => ({
    name,
    x: 0,
    y: 0,
    z: 0,
    yIsGroundLevel: true,
  }));
}

it("keeps the labels of the latest opening", async () => {
  vi.mocked(loadPrefabsXml).mockResolvedValue([]);
  const { doms, labels, open } = setup();
  labels.change("german");
  open();
  await flush();

  labels.change("french");
  labels.load("french", { farm: "Ferme" });
  open();
  await flush();
  labels.load("german", { farm: "Bauernhof" });
  await flush();
  expect(doms.missings.innerHTML).toContain("Ferme / farm");
});

it("keeps the counts of the latest opening", async () => {
  const oldMap = Promise.withResolvers<Prefab[]>();
  vi.mocked(loadPrefabsXml)
    .mockReturnValueOnce(oldMap.promise)
    .mockResolvedValueOnce(prefabsOf("farm", "house"));
  const { doms, labels, open } = setup();
  labels.load("english", {});
  open();
  open();
  await flush();

  oldMap.resolve(prefabsOf("farm"));
  await flush();
  expect(doms.count.textContent).toBe("2");
  expect(doms.detailCounts.total.inMap.textContent).toBe("2");
  expect(doms.missings.innerHTML).toBe("");
});
