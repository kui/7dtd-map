import type {
  FileProcessorInputMessage,
  FileProcessorOutputMessage,
} from "../worker/types.ts";
import type { BundledMapHandler } from "./bundled-map-handler.ts";
import type {
  DialogHandler,
  FileProgressionIndicator,
} from "./dialog-handler.ts";
import type { DndHandler } from "./dnd-handler.ts";

import type { MapFileName } from "../../lib/map-files.ts";
import {
  getPreferWorldFileName,
  hasPreferWorldFileNameIn,
  isMapFileName,
  MAP_FILE_NAMES,
  PREFER_WORLD_FILE_NAMES,
} from "../../lib/map-files.ts";
import { isOneOf } from "../../lib/type-guards.ts";
import * as storage from "../lib/storage.ts";
import { basename, fetchCompleteBlob, printError } from "../lib/utils.ts";
import { errorMessage } from "../lib/errors.ts";
import * as events from "../lib/events.ts";
import { runOneshotWorker } from "../lib/oneshot-worker.ts";

/** The `data-remember` of the map name input. */
const MAP_NAME_KEY = "mapName";

const PROCESS_REQUIRED_NAMES = [
  "biomes.png",
  "splat3.png",
  "splat3_processed.png",
  "splat4.png",
  "splat4_processed.png",
  "radiation.png",
  "dtm.raw",
] as const;
export type ProcessRequiredFileName = (typeof PROCESS_REQUIRED_NAMES)[number];

/**
 * File names that cannot be decide whether or not be already processed by its name.
 * In other words, this names are intersected with `storage.MapFileName` and `FileProcessor.AcceptableFileName`.
 */
type StateRequiredMapFileName = Extract<MapFileName, ProcessRequiredFileName>;

/** map file names that are not required to be processed */
type NeverProcessRequiredMapFileName = Exclude<
  MapFileName,
  ProcessRequiredFileName
>;

/** File names that are required to be processed and not included in world file names */
type AlwaysProcessRequiredFileName = Exclude<
  ProcessRequiredFileName,
  MapFileName
>;

type ResourceLike =
  | { name: MapFileName; remove: true }
  | { name: StateRequiredMapFileName; blob: Blob; alreadyProcessed: boolean }
  | { name: StateRequiredMapFileName; url: string; alreadyProcessed: boolean }
  | { name: NeverProcessRequiredMapFileName; blob: Blob }
  | { name: NeverProcessRequiredMapFileName; url: string }
  | { name: AlwaysProcessRequiredFileName; blob: Blob }
  | { name: AlwaysProcessRequiredFileName; url: string };

interface Doms {
  files: HTMLInputElement;
  clearMap: HTMLButtonElement;
  mapName: HTMLInputElement;
}

type EventMessage = MapFileName[];

export class FileHandler {
  #doms: Doms;
  #dialogHandler: DialogHandler;
  #bundledMapHandler: BundledMapHandler;
  #processorFactory: () => Worker;
  #workspace: Promise<storage.MapDir>;
  #depletedFileHandler = new DepletedFileHandler();
  #listeners = new events.ListenerManager<EventMessage>();
  #processing = false;
  /** Whether the current task has stored or removed a map file. */
  #workspaceChanged = false;

  constructor(
    doms: Doms,
    dialogHandler: DialogHandler,
    processorFactory: () => Worker,
    dndHandler: DndHandler,
    bundledMapHandler: BundledMapHandler,
    workspace: Promise<storage.MapDir> = storage.workspaceDir(),
  ) {
    this.#doms = doms;
    this.#dialogHandler = dialogHandler;
    this.#bundledMapHandler = bundledMapHandler;
    this.#processorFactory = processorFactory;
    this.#workspace = workspace;

    doms.files.addEventListener("change", () => {
      if (!doms.files.files) return;
      const files = Array.from(doms.files.files);
      // WHY: the browser fires no change event when the same files are picked again.
      doms.files.value = "";
      // WHY: webkitdirectory selections expose the chosen directory via the first file's webkitRelativePath ("<dir>/<file>"). Use it so the Map Name row gets the same immediate feedback as drag-and-drop.
      const dir = files[0]?.webkitRelativePath.split("/")[0];
      this.#runExclusively(async () => {
        if (dir) this.#setMapName(dir);
        await this.#pushFiles(files);
      }).catch(printError);
    });
    doms.clearMap.addEventListener("click", () => {
      this.#runExclusively(async () => {
        this.#setMapName("");
        await this.#clear();
      }).catch(printError);
    });
    dndHandler.addListener(({ files }) =>
      this.#runExclusively(() => this.#pushEntries(files)),
    );
    bundledMapHandler.addListener(async ({ mapName, mapDir }) => {
      console.log("Select bundled map", mapName);
      await this.#runExclusively(async () => {
        this.#setMapName(mapName);
        await this.#pushUrls(
          Array.from(MAP_FILE_NAMES).map((name) => `${mapDir}/${name}`),
          // WHY: bundled world files are preprocessed by tools/copy-map-files.ts, so no further preprocessing is needed.
          true,
        );
      });
    });
  }

  async initialize() {
    const workspace = await this.#workspace;
    const existing = await workspace.list();
    const update = Array.from(MAP_FILE_NAMES).filter((n) => existing.has(n));
    if (update.length === 0) return;
    await this.#listeners.dispatch(update);
  }

  addListener(fn: events.Listener<EventMessage>) {
    this.#listeners.addListener(fn);
  }

  get isProcessing() {
    return this.#processing;
  }

  async #runExclusively(task: () => Promise<void>) {
    if (this.#processing) {
      // WHY: the user can close the progress with Esc, and would then see no reason for the refusal.
      this.#dialogHandler.open();
      throw new Error("Already processing");
    }
    this.#processing = true;
    this.#workspaceChanged = false;
    const earlierMapName = this.#doms.mapName.value;
    try {
      await task();
      this.#dialogHandler.close();
    } catch (e) {
      if (!this.#workspaceChanged) this.#restoreMapName(earlierMapName);
      this.#dialogHandler.showError(errorMessage(e));
      throw e;
    } finally {
      this.#processing = false;
    }
  }

  async #pushFiles(files: File[]) {
    rejectEmptyFiles(files);
    this.#bundledMapHandler.clearSelection();
    await this.#process(
      files.flatMap((file) => {
        const name = file.name;
        if (isStateRequiredMapFile(name)) {
          return { name, blob: file, alreadyProcessed: false };
        } else if (isNeverProcessRequiredMapFile(name)) {
          return { name, blob: file };
        } else if (isAlwaysProcessRequiredFile(name)) {
          return { name, blob: file };
        } else {
          console.warn("Ignore file: name=", name);
          return [];
        }
      }),
    );
  }

  async #pushEntries(entries: FileSystemEntry[]) {
    const [entry] = entries;
    if (!entry) return;
    if (entries.length === 1 && isDirectory(entry)) {
      this.#setMapName(entry.name);
      await this.#pushFiles(await readFiles(await listEntries(entry)));
      return;
    }
    await this.#pushFiles(await readFiles(entries));
  }

  async #pushUrls(urls: string[], alreadyProcessed = false) {
    await this.#process(
      urls.flatMap((url) => {
        const name = basename(url);
        if (isStateRequiredMapFile(name)) {
          return { name, url, alreadyProcessed };
        } else if (isNeverProcessRequiredMapFile(name)) {
          return { name, url };
        } else if (isAlwaysProcessRequiredFile(name)) {
          if (alreadyProcessed) {
            throw new Error(`This file must be processed in advance: ${name}`);
          }
          return { name, url };
        } else {
          console.log(
            "Ignore file: name=",
            name,
            "alreadyProcessed=",
            alreadyProcessed,
          );
          return [];
        }
      }),
    );
  }

  async #clear() {
    this.#bundledMapHandler.clearSelection();
    await this.#process(
      Array.from(MAP_FILE_NAMES).map((name) => ({ name, remove: true })),
    );
  }

  async #process(resourceList: ResourceLike[]) {
    this.#dialogHandler.state = "processing";
    let progression: FileProgressionIndicator | null = null;
    if (resourceList.some((r) => !("remove" in r))) {
      progression = this.#dialogHandler.createProgression(
        resourceList.map(({ name }) => name),
      );
      this.#dialogHandler.open();
    }

    const workspace = await this.#workspace;
    const processedNames: MapFileName[] = [];
    const announce = async () => {
      if (processedNames.length === 0) return;
      await this.#listeners.dispatch(processedNames);
    };

    try {
      // WHY: one lock for all files, so that no draw mixes the files of two maps.
      await storage.withWorkspaceLock("exclusive", () =>
        this.#storeAll(resourceList, workspace, progression, processedNames),
      );
    } catch (e) {
      await announce().catch(printError);
      throw e;
    }
    await announce();
  }

  /** Adds each file to `processedNames` once it is stored, even if a later one fails. */
  async #storeAll(
    resourceList: ResourceLike[],
    workspace: storage.MapDir,
    progression: FileProgressionIndicator | null,
    processedNames: MapFileName[],
  ) {
    const resourceNames = resourceList.map(({ name }) => name);
    // TODO parallelize
    for (const resource of resourceList) {
      if (hasPreferWorldFileNameIn(resource.name, resourceNames)) {
        console.log(
          "Skip ",
          resource.name,
          " because ",
          getPreferWorldFileName(resource.name),
          " is already in the list",
        );
        progression?.setState(resource.name, "skipped");
        continue;
      }

      try {
        // WHY: removing a file that does not exist succeeds but changes nothing.
        const changes =
          !("remove" in resource) ||
          (await workspace.list()).has(resource.name);
        processedNames.push(await this.#store(resource, workspace));
        if (changes) this.#workspaceChanged = true;
        this.#updateSplatWarning(resource);
      } catch (e) {
        const action = "remove" in resource ? "remove" : "load";
        throw resourceError(action, resource.name, e);
      }
      progression?.setState(resource.name, "completed");
    }
  }

  #updateSplatWarning(resource: ResourceLike) {
    if (!this.#depletedFileHandler.isSupport(resource.name)) return;
    this.#depletedFileHandler.handle(
      resource.name,
      "remove" in resource,
      "alreadyProcessed" in resource && resource.alreadyProcessed,
    );
  }

  /** Resolves to the name of the map file that was written or removed. */
  async #store(
    resource: ResourceLike,
    workspace: storage.MapDir,
  ): Promise<MapFileName> {
    if ("remove" in resource) {
      console.log("Remove", resource.name);
      await workspace.remove(resource.name);
      return resource.name;
    } else if (
      isNeverProcessRequiredResource(resource) ||
      (isStateRequiredResource(resource) && resource.alreadyProcessed)
    ) {
      console.log("Copy", resource.name);
      await workspace.put(
        resource.name,
        "blob" in resource
          ? resource.blob
          : await fetchCompleteBlob(resource.url),
      );
      return resource.name;
    } else if (
      isAlwaysProcessRequiredResource(resource) ||
      (isStateRequiredResource(resource) && !resource.alreadyProcessed)
    ) {
      console.log("Process", resource.name);
      console.time(`Process ${resource.name}`);
      const result = await this.#processInWorker(resource);
      console.timeEnd(`Process ${resource.name}`);
      console.log("Processed", result.name, "size=", result.size);
      return result.name;
    } else {
      throw new Error(`Unexpected resource: ${resource.name}`);
    }
  }

  #processInWorker(
    message: FileProcessorInputMessage,
  ): Promise<FileProcessorOutputMessage> {
    return runOneshotWorker(this.#processorFactory(), message);
  }

  #restoreMapName(name: string) {
    const { mapName } = this.#doms;
    // WHY: tabs share the remembered name, and another one may have chosen a map since.
    const isRemembered = localStorage.getItem(MAP_NAME_KEY) === mapName.value;
    if (isRemembered) this.#setMapName(name);
    else mapName.value = name;
  }

  #setMapName(name: string) {
    this.#doms.mapName.value = name;
    this.#doms.mapName.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function resourceError(action: "load" | "remove", name: string, e: unknown) {
  return new Error(`Failed to ${action} ${name}: ${errorMessage(e)}`, {
    cause: e,
  });
}

/** Files that the load would not use may be empty. */
function rejectEmptyFiles(files: File[]) {
  const names = files.map(({ name }) => name);
  for (const { name, size } of files) {
    if (size > 0 || !isLoadable(name)) continue;
    if (hasPreferWorldFileNameIn(name, names)) continue;
    throw resourceError("load", name, new Error("the file is empty"));
  }
}

function isLoadable(name: string): boolean {
  return isMapFileName(name) || isProcessRequired(name);
}

function isProcessRequired(name: string): name is ProcessRequiredFileName {
  return isOneOf(PROCESS_REQUIRED_NAMES, name);
}

function isStateRequiredMapFile(
  name: string,
): name is StateRequiredMapFileName {
  return isMapFileName(name) && isProcessRequired(name);
}

function isNeverProcessRequiredMapFile(
  name: string,
): name is NeverProcessRequiredMapFileName {
  return isMapFileName(name) && !isProcessRequired(name);
}

function isAlwaysProcessRequiredFile(
  name: string,
): name is AlwaysProcessRequiredFileName {
  return !isMapFileName(name) && isProcessRequired(name);
}

function isStateRequiredResource(
  resource: ResourceLike,
): resource is
  | { name: StateRequiredMapFileName; blob: Blob; alreadyProcessed: boolean }
  | { name: StateRequiredMapFileName; url: string; alreadyProcessed: boolean } {
  return isStateRequiredMapFile(resource.name);
}

function isNeverProcessRequiredResource(resource: ResourceLike): resource is
  | { name: NeverProcessRequiredMapFileName; blob: Blob }
  | {
      name: NeverProcessRequiredMapFileName;
      url: string;
    } {
  return isNeverProcessRequiredMapFile(resource.name);
}

function isAlwaysProcessRequiredResource(resource: ResourceLike): resource is
  | { name: AlwaysProcessRequiredFileName; blob: Blob }
  | {
      name: AlwaysProcessRequiredFileName;
      url: string;
    } {
  return isAlwaysProcessRequiredFile(resource.name);
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectory(
  entry: FileSystemEntry,
): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function readFiles(entries: FileSystemEntry[]): Promise<File[]> {
  return Promise.all(
    entries.filter(isFile).flatMap((entry) => {
      if (isLoadable(entry.name)) return [toFile(entry)];
      console.warn("Ignore file: name=", entry.name);
      return [];
    }),
  );
}

async function toFile(entry: FileSystemFileEntry): Promise<File> {
  try {
    return await new Promise((resolve, reject) => {
      entry.file(resolve, reject);
    });
  } catch (e) {
    throw resourceError("load", entry.name, e);
  }
}

async function listEntries(
  entry: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = entry.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    // WHY: a call returns only part of a large folder; an empty batch marks the end.
    if (batch.length === 0) return entries;
    entries.push(...batch);
  }
}

type DeplateOrPreferedFileName =
  | keyof typeof PREFER_WORLD_FILE_NAMES
  | (typeof PREFER_WORLD_FILE_NAMES)[keyof typeof PREFER_WORLD_FILE_NAMES];

/**
 * State whether or not to use the depleted version of the file.
 */
class DepletedFileHandler {
  constructor() {
    if (localStorage.getItem("useSplat3Png")) {
      document.body.classList.add("use-splat3-png");
    }
    if (localStorage.getItem("useSplat4Png")) {
      document.body.classList.add("use-splat4-png");
    }
  }

  isSupport(worldFileName: string): worldFileName is DeplateOrPreferedFileName {
    return Object.entries(PREFER_WORLD_FILE_NAMES).some((e) =>
      e.includes(worldFileName),
    );
  }

  handle(
    deplateOrPreferedFileName: DeplateOrPreferedFileName,
    removing: boolean,
    alreadyProcessed: boolean,
  ) {
    switch (deplateOrPreferedFileName) {
      case "splat3.png":
        this.useSplat3Png = !removing && !alreadyProcessed;
        break;
      case "splat3_processed.png":
        this.useSplat3Png = false;
        break;
      case "splat4.png":
        this.useSplat4Png = !removing && !alreadyProcessed;
        break;
      case "splat4_processed.png":
        this.useSplat4Png = false;
        break;
    }
  }

  set useSplat3Png(value: boolean) {
    if (value) {
      localStorage.setItem("useSplat3Png", "t");
      document.body.classList.add("use-splat3-png");
    } else {
      localStorage.removeItem("useSplat3Png");
      document.body.classList.remove("use-splat3-png");
    }
  }
  set useSplat4Png(value: boolean) {
    if (value) {
      localStorage.setItem("useSplat4Png", "t");
      document.body.classList.add("use-splat4-png");
    } else {
      localStorage.removeItem("useSplat4Png");
      document.body.classList.remove("use-splat4-png");
    }
  }
}
