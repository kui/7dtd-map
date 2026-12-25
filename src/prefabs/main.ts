import { LabelHandler } from "../lib/label-handler.ts";
import type { Labels } from "../lib/labels.ts";
import { component } from "../lib/dom-utils.ts";
import { printError } from "../lib/utils.ts";

function main() {
  const labelHandler = new LabelHandler(
    { language: component("label-lang", HTMLSelectElement) },
    "../labels",
    navigator.languages,
  );
  const labelHolder = labelHandler.holder;
  let latestRun = 0;
  const updateLabels = async () => {
    const run = ++latestRun;
    const prefabLabels = await labelHolder.get("prefabs");
    if (run !== latestRun) return;
    updatePrefabLabels(prefabLabels);
    const [blockLabels, shapeLabels] = await Promise.all([
      labelHolder.get("blocks"),
      labelHolder.get("shapes"),
    ]);
    if (run !== latestRun) return;
    updateBlockLabels(blockLabels, shapeLabels);
  };
  labelHandler.addListener(updateLabels);
  updateLabels().catch(printError);
}

function updatePrefabLabels(labels: Labels) {
  const name = document.querySelector(".prefab_name")?.textContent.trim();
  if (!name) return;
  const labelEl = document.querySelector(".prefab_label");
  if (!labelEl) return;
  labelEl.textContent = labels.get(name) ?? "-";
}

function updateBlockLabels(blockLabels: Labels, shapeLabels: Labels) {
  for (const blockEl of component("blocks", HTMLElement).querySelectorAll(
    ".block",
  )) {
    const name = blockEl.querySelector(".block_name")?.textContent.trim();
    if (!name) continue;
    const labelEl = blockEl.querySelector(".block_label");
    if (!labelEl) continue;
    labelEl.textContent = blockLabels.get(name) ?? shapeLabels.get(name) ?? "-";
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
