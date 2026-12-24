import { FileHandler } from "../index/file-handler.ts";
import { MapDir } from "../lib/storage.ts";
import type { BundledMapHandler } from "../index/bundled-map-handler.ts";
import type { DialogHandler } from "../index/dialog-handler.ts";
import type { DndHandler } from "../index/dnd-handler.ts";
import type { FileProcessorInputMessage } from "../worker/types.ts";
import {
  getMapFileName,
  MAP_FILE_NAMES,
  type MapFileName,
} from "../../lib/map-files.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeDirHandle {
  kind = "directory" as const;
  name = "workspace";
  files = new Map<string, Blob>();

  constructor(initial: Record<string, string> = {}) {
    for (const [name, text] of Object.entries(initial)) {
      this.files.set(name, new Blob([text]));
    }
  }

  getFileHandle(name: string, opts?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!opts?.create) return Promise.reject(notFound());
      this.files.set(name, new Blob());
    }
    return Promise.resolve({
      getFile: () => Promise.resolve(this.files.get(name)),
      createWritable: () =>
        Promise.resolve({
          write: (data: Blob) => {
            this.files.set(name, data);
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        }),
    });
  }

  removeEntry(name: string) {
    return this.files.delete(name)
      ? Promise.resolve()
      : Promise.reject(notFound());
  }

  async *keys(): AsyncIterableIterator<string> {
    yield* this.files.keys();
  }
}

function notFound() {
  return new DOMException("not found", "NotFoundError");
}

/** Stands in for the file-processor worker: writes "processed <input>". */
class FakeProcessor {
  processed: string[] = [];
  failing = new Set<string>();
  /** Workers do not reply until this resolves. */
  gate = Promise.resolve();
  #workspace: MapDir;

  constructor(workspace: MapDir) {
    this.#workspace = workspace;
  }

  createWorker(): Worker {
    let reply: (event: { data: unknown }) => void = () => {};
    return {
      addEventListener: (type: string, listener: typeof reply) => {
        if (type === "message") reply = listener;
      },
      postMessage: (message: FileProcessorInputMessage) => {
        void this.#process(message).then((data) => {
          reply({ data });
        });
      },
      terminate: () => {},
    } as unknown as Worker;
  }

  async #process(message: FileProcessorInputMessage) {
    await this.gate;
    this.processed.push(message.name);
    if (this.failing.has(message.name)) return { ok: false };
    const source =
      "blob" in message ? await message.blob.text() : `url ${message.url}`;
    const name = getMapFileName(message.name);
    const output = new Blob([`processed ${source}`]);
    await this.#workspace.put(name, output);
    return { ok: true, value: { name, size: output.size } };
  }
}

class FakeDialog {
  isOpen = false;
  openCount = 0;
  state = "dragover";
  /** The rows of the latest progress list. */
  progress: Record<string, string> = {};

  open() {
    this.openCount++;
    this.isOpen = true;
  }
  close() {
    this.isOpen = false;
  }
  createProgression(names: string[]) {
    this.progress = Object.fromEntries(names.map((n) => [n, "processing"]));
    return {
      setState: (name: string, state: string) => {
        this.progress[name] = state;
      },
    };
  }
}

function setup(initialFiles: Record<string, string> = {}) {
  const dir = new FakeDirHandle(initialFiles);
  const workspace = new MapDir(dir as unknown as FileSystemDirectoryHandle);
  const processor = new FakeProcessor(workspace);
  const dialog = new FakeDialog();
  const filesInput = Object.assign(new EventTarget(), {
    files: null as File[] | null,
  });
  const clearButton = new EventTarget();
  const mapNameInput = Object.assign(new EventTarget(), { value: "" });
  // WHY: other handlers learn the new name from the input event, not from the value.
  const announcedMapNames: string[] = [];
  mapNameInput.addEventListener("input", () => {
    announcedMapNames.push(mapNameInput.value);
  });
  let drop: (m: { files: FileSystemEntry[] }) => unknown = () => {};
  let selectBundled: (m: {
    mapName: string;
    mapDir: string;
  }) => unknown = () => {};

  const handler = new FileHandler(
    {
      files: filesInput as unknown as HTMLInputElement,
      clearMap: clearButton as unknown as HTMLButtonElement,
      mapName: mapNameInput as unknown as HTMLInputElement,
    },
    dialog as unknown as DialogHandler,
    () => processor.createWorker(),
    {
      addListener: (fn: typeof drop) => {
        drop = fn;
      },
    } as unknown as DndHandler,
    {
      addListener: (fn: typeof selectBundled) => {
        selectBundled = fn;
      },
    } as unknown as BundledMapHandler,
    Promise.resolve(workspace),
  );
  const updates: MapFileName[][] = [];
  handler.addListener((names) => {
    updates.push(names);
  });

  return {
    handler,
    processor,
    dialog,
    updates,
    announcedMapNames,
    mapNameInput,
    pick(files: File[]) {
      filesInput.files = files;
      filesInput.dispatchEvent(new Event("change"));
    },
    async drop(entries: FileSystemEntry[]) {
      // WHY: in the page, the drag has already opened the dialog by the time of the drop.
      dialog.state = "dragover";
      dialog.open();
      await drop({ files: entries });
    },
    async selectBundledMap(mapName: string) {
      await selectBundled({ mapName, mapDir: `maps/${mapName}` });
    },
    clickClear() {
      clearButton.dispatchEvent(new Event("click"));
    },
    async contents() {
      const entries = await Promise.all(
        Array.from(dir.files, async ([name, blob]) => [
          name,
          await blob.text(),
        ]),
      );
      return Object.fromEntries(entries) as Record<string, string>;
    },
    async nextUpdate() {
      const count = updates.length;
      await vi.waitFor(() => {
        expect(updates.length).toBeGreaterThan(count);
      });
      return new Set(updates[count]);
    },
  };
}

function file(name: string, directory?: string): File {
  const f = new File([name], name);
  Object.defineProperty(f, "webkitRelativePath", {
    value: directory ? `${directory}/${name}` : "",
  });
  return f;
}

function fileEntry(name: string): FileSystemEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (resolve: (f: File) => void) => {
      resolve(new File([name], name));
    },
  } as unknown as FileSystemEntry;
}

function directoryEntry(
  name: string,
  children: FileSystemEntry[],
): FileSystemEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let remaining = children;
      return {
        readEntries: (resolve: (entries: FileSystemEntry[]) => void) => {
          resolve(remaining);
          remaining = [];
        },
      };
    },
  } as unknown as FileSystemEntry;
}

/** A world folder as the game writes it, and what loading it should store. */
const WORLD_FILES = [
  "map_info.xml",
  "biomes.png",
  "splat3_processed.png",
  "splat4_processed.png",
  "radiation.png",
  "prefabs.xml",
  "dtm.raw",
];
const LOADED_WORLD = {
  "map_info.xml": "map_info.xml",
  "biomes.png": "processed biomes.png",
  "splat3.png": "processed splat3_processed.png",
  "splat4.png": "processed splat4_processed.png",
  "radiation.png": "processed radiation.png",
  "prefabs.xml": "prefabs.xml",
  "dtm_block.raw.gz": "processed dtm.raw",
};

let storedItems: Map<string, string>;
let bodyClasses: Set<string>;
let errors: unknown[];

beforeEach(() => {
  storedItems = new Map();
  bodyClasses = new Set();
  errors = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storedItems.get(key) ?? null,
    setItem: (key: string, value: string) => storedItems.set(key, value),
    removeItem: (key: string) => storedItems.delete(key),
  });
  vi.stubGlobal("document", {
    body: {
      classList: {
        add: (c: string) => bodyClasses.add(c),
        remove: (c: string) => bodyClasses.delete(c),
      },
    },
  });
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(new Response(`fetched ${url}`)),
  );
  for (const method of ["log", "warn", "debug", "time", "timeEnd"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  vi.spyOn(console, "error").mockImplementation((_format, error) => {
    errors.push(error);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FileHandler.initialize", () => {
  it("does not dispatch update when workspace has no map files", async () => {
    const app = setup();

    await app.handler.initialize();

    expect(app.updates).toEqual([]);
  });

  it("ignores unrelated files in the workspace", async () => {
    const app = setup({ "junk.bin": "x", "notes.txt": "x" });

    await app.handler.initialize();

    expect(app.updates).toEqual([]);
  });

  it("dispatches only existing map file names", async () => {
    const app = setup({
      "map_info.xml": "x",
      "biomes.png": "x",
      "junk.bin": "x",
    });

    await app.handler.initialize();

    expect(app.updates.map((u) => new Set(u))).toEqual([
      new Set(["map_info.xml", "biomes.png"]),
    ]);
  });
});

describe("FileHandler: picking files", () => {
  it("stores a world folder and announces the stored files", async () => {
    const app = setup();

    app.pick(WORLD_FILES.map((n) => file(n, "My World")));
    const update = await app.nextUpdate();

    expect(await app.contents()).toEqual(LOADED_WORLD);
    expect(update).toEqual(new Set(Object.keys(LOADED_WORLD)));
    await vi.waitFor(() => {
      expect(app.dialog.isOpen).toBe(false);
    });
    expect(app.dialog.progress).toEqual(
      Object.fromEntries(WORLD_FILES.map((n) => [n, "completed"])),
    );
    expect(app.announcedMapNames).toEqual(["My World"]);
    expect(errors).toEqual([]);
  });

  it("keeps the map name when the files have no folder", async () => {
    const app = setup();
    app.mapNameInput.value = "Previous";

    app.pick([file("prefabs.xml")]);
    await app.nextUpdate();

    expect(app.mapNameInput.value).toBe("Previous");
    expect(app.announcedMapNames).toEqual([]);
  });

  it("ignores unknown files", async () => {
    const app = setup();

    app.pick([file("main.ttw"), file("prefabs.xml"), file("checksums.txt")]);
    const update = await app.nextUpdate();

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
    expect(update).toEqual(new Set(["prefabs.xml"]));
    expect(Object.keys(app.dialog.progress)).toEqual(["prefabs.xml"]);
    expect(app.processor.processed).toEqual([]);
  });

  it("announces nothing when no file is known", async () => {
    const app = setup();

    await app.drop([fileEntry("main.ttw")]);

    expect(app.updates).toEqual([]);
    expect(app.dialog.isOpen).toBe(false);
    expect(errors).toEqual([]);
  });

  it("accepts an empty selection", async () => {
    const app = setup({ "biomes.png": "old" });
    app.mapNameInput.value = "Previous";

    app.pick([]);
    await app.handler.initialize();

    expect(await app.contents()).toEqual({ "biomes.png": "old" });
    expect(app.mapNameInput.value).toBe("Previous");
    expect(errors).toEqual([]);
  });

  it("leaves the other files of the loaded map in place", async () => {
    const app = setup({ "biomes.png": "old" });

    app.pick([file("prefabs.xml")]);
    await app.nextUpdate();

    expect(await app.contents()).toEqual({
      "biomes.png": "old",
      "prefabs.xml": "prefabs.xml",
    });
  });
});

describe("FileHandler: drag and drop", () => {
  it("loads the files in a dropped folder and takes its name", async () => {
    const app = setup();

    await app.drop([
      directoryEntry("My World", [
        ...WORLD_FILES.map(fileEntry),
        fileEntry("main.ttw"),
        directoryEntry("Region", [fileEntry("prefabs.xml")]),
      ]),
    ]);

    expect(await app.contents()).toEqual(LOADED_WORLD);
    expect(app.updates.map((u) => new Set(u))).toEqual([
      new Set(Object.keys(LOADED_WORLD)),
    ]);
    expect(app.announcedMapNames).toEqual(["My World"]);
  });

  it("loads a single dropped file without renaming the map", async () => {
    const app = setup();

    await app.drop([fileEntry("prefabs.xml")]);

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
    expect(app.announcedMapNames).toEqual([]);
  });

  it("loads only the files when several items are dropped", async () => {
    const app = setup();

    await app.drop([
      directoryEntry("My World", [fileEntry("biomes.png")]),
      fileEntry("prefabs.xml"),
      fileEntry("map_info.xml"),
    ]);

    expect(await app.contents()).toEqual({
      "prefabs.xml": "prefabs.xml",
      "map_info.xml": "map_info.xml",
    });
    expect(app.announcedMapNames).toEqual([]);
  });
});

describe("FileHandler: splat files", () => {
  it.each(["splat3", "splat4"])(
    "uses %s_processed.png when both versions are loaded",
    async (splat) => {
      const app = setup();

      app.pick([file(`${splat}.png`), file(`${splat}_processed.png`)]);
      await app.nextUpdate();

      expect(await app.contents()).toEqual({
        [`${splat}.png`]: `processed ${splat}_processed.png`,
      });
      expect(app.processor.processed).toEqual([`${splat}_processed.png`]);
      expect(app.dialog.progress).toEqual({
        [`${splat}.png`]: "skipped",
        [`${splat}_processed.png`]: "completed",
      });
      expect(bodyClasses).toEqual(new Set());
    },
  );

  it.each(["splat3", "splat4"])(
    "warns while %s.png is used instead of the processed file",
    async (splat) => {
      const warning = `use-${splat}-png`;
      const app = setup();

      app.pick([file(`${splat}.png`)]);
      await app.nextUpdate();

      expect(await app.contents()).toEqual({
        [`${splat}.png`]: `processed ${splat}.png`,
      });
      expect(bodyClasses).toEqual(new Set([warning]));

      // WHY: a new handler stands for a reload of the page.
      bodyClasses.clear();
      setup();
      expect(bodyClasses).toEqual(new Set([warning]));

      app.pick([file(`${splat}_processed.png`)]);
      await app.nextUpdate();
      expect(bodyClasses).toEqual(new Set());
      expect(storedItems).toEqual(new Map());
    },
  );

  it("drops the warnings when the map is cleared", async () => {
    const app = setup();
    app.pick([file("splat3.png"), file("splat4.png")]);
    await app.nextUpdate();

    app.clickClear();
    await app.nextUpdate();

    expect(bodyClasses).toEqual(new Set());
    expect(storedItems).toEqual(new Map());
  });

  it("drops the warnings when a bundled map is loaded", async () => {
    const app = setup();
    app.pick([file("splat3.png"), file("splat4.png")]);
    await app.nextUpdate();

    await app.selectBundledMap("Navezgane");

    expect(bodyClasses).toEqual(new Set());
    expect(storedItems).toEqual(new Map());
  });
});

describe("FileHandler: bundled maps", () => {
  it("stores the already processed files of the map as they are", async () => {
    const app = setup();

    await app.selectBundledMap("Navezgane");

    expect(await app.contents()).toEqual(
      Object.fromEntries(
        Array.from(MAP_FILE_NAMES, (n) => [n, `fetched maps/Navezgane/${n}`]),
      ),
    );
    expect(app.updates.map((u) => new Set(u))).toEqual([
      new Set(MAP_FILE_NAMES),
    ]);
    expect(app.processor.processed).toEqual([]);
    expect(app.announcedMapNames).toEqual(["Navezgane"]);
    expect(app.dialog.isOpen).toBe(false);
  });
});

describe("FileHandler: clearing the map", () => {
  it("removes the map files and the map name without a dialog", async () => {
    // WHY: only some of the map files exist, so removal has to skip the missing ones.
    const app = setup({ "biomes.png": "x", "prefabs.xml": "x" });
    app.mapNameInput.value = "My World";

    app.clickClear();
    const update = await app.nextUpdate();

    expect(await app.contents()).toEqual({});
    expect(update).toEqual(new Set(MAP_FILE_NAMES));
    expect(app.announcedMapNames).toEqual([""]);
    expect(app.dialog.openCount).toBe(0);
    expect(errors).toEqual([]);
  });
});

describe("FileHandler: while and after processing", () => {
  it("shows the progress and refuses another load until it finishes", async () => {
    const app = setup();
    const gate = Promise.withResolvers<undefined>();
    app.processor.gate = gate.promise;

    app.pick([file("biomes.png")]);
    await vi.waitFor(() => {
      expect(app.dialog.isOpen).toBe(true);
    });
    expect(app.dialog.state).toBe("processing");
    expect(app.dialog.progress).toEqual({ "biomes.png": "processing" });

    await expect(app.selectBundledMap("Navezgane")).rejects.toThrow(
      "Already processing",
    );
    gate.resolve(undefined);
    await app.nextUpdate();

    expect(await app.contents()).toEqual({
      "biomes.png": "processed biomes.png",
    });
  });

  it("reports a file that fails and does not announce it", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");

    app.pick([file("biomes.png")]);
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
    });

    expect(await app.contents()).toEqual({});
    expect(app.updates.flat()).not.toContain("biomes.png");
    expect(app.dialog.progress["biomes.png"]).not.toBe("completed");
  });

  it("loads again after the dialog of a failed load is closed", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");
    await expect(app.drop([fileEntry("biomes.png")])).rejects.toThrow();

    app.dialog.close();
    await app.drop([fileEntry("prefabs.xml")]);

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
    expect(app.updates).toEqual([["prefabs.xml"]]);
    expect(app.dialog.isOpen).toBe(false);
  });
});
