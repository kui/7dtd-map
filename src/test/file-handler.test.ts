import { FileHandler } from "../index/file-handler.ts";
import { MapDir, withWorkspaceLock } from "../lib/storage.ts";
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
  /** Names that cannot be written or removed. */
  failing = new Set<string>();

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
            if (this.failing.has(name)) return Promise.reject(broken());
            this.files.set(name, data);
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
          abort: () => Promise.resolve(),
        }),
    });
  }

  removeEntry(name: string) {
    if (this.failing.has(name)) return Promise.reject(broken());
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

function broken() {
  return new DOMException("storage is broken", "UnknownError");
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
    if (this.failing.has(message.name)) {
      return { ok: false, message: "wrong PNG signature" };
    }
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
  error = "";
  /** The rows of the latest progress list. */
  progress: Record<string, string> = {};

  open() {
    this.openCount++;
    this.isOpen = true;
  }
  close() {
    this.isOpen = false;
  }
  showError(message: string) {
    this.error = message;
    this.state = "error";
    this.open();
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

function setup(
  initialFiles: Record<string, string> = {},
  openWorkspace?: (workspace: MapDir) => Promise<MapDir>,
) {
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
  let clearedSelections = 0;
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
      clearSelection: () => {
        clearedSelections++;
      },
    } as unknown as BundledMapHandler,
    openWorkspace?.(workspace) ?? Promise.resolve(workspace),
  );
  const updates: MapFileName[][] = [];
  handler.addListener((names) => {
    updates.push(names);
  });

  return {
    handler,
    dir,
    processor,
    dialog,
    updates,
    announcedMapNames,
    mapNameInput,
    clearedSelections: () => clearedSelections,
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

function file(name: string, directory?: string, content = name): File {
  const f = new File([content], name);
  Object.defineProperty(f, "webkitRelativePath", {
    value: directory ? `${directory}/${name}` : "",
  });
  return f;
}

function fileEntry(name: string, content = name): FileSystemEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (resolve: (f: File) => void) => {
      resolve(new File([content], name));
    },
  } as unknown as FileSystemEntry;
}

function unreadableEntry(name: string): FileSystemEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (_: unknown, reject: (e: unknown) => void) => {
      reject(new DOMException("file is gone", "NotFoundError"));
    },
  } as unknown as FileSystemEntry;
}

/** Like Chromium, returns at most 100 entries per `readEntries()` call. */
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
          resolve(remaining.slice(0, 100));
          remaining = remaining.slice(100);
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
  "spawnpoints.xml",
  "dtm.raw",
];
const LOADED_WORLD = {
  "map_info.xml": "map_info.xml",
  "biomes.png": "processed biomes.png",
  "splat3.png": "processed splat3_processed.png",
  "splat4.png": "processed splat4_processed.png",
  "radiation.png": "processed radiation.png",
  "prefabs.xml": "prefabs.xml",
  "spawnpoints.xml": "spawnpoints.xml",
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
        ...WORLD_FILES.map((n) => fileEntry(n)),
        fileEntry("main.ttw"),
        directoryEntry("Region", [fileEntry("prefabs.xml", "nested")]),
      ]),
    ]);

    expect(await app.contents()).toEqual(LOADED_WORLD);
    expect(app.updates.map((u) => new Set(u))).toEqual([
      new Set(Object.keys(LOADED_WORLD)),
    ]);
    expect(app.announcedMapNames).toEqual(["My World"]);
  });

  it("reads every batch of a large folder", async () => {
    const app = setup();
    const junk = Array.from({ length: 250 }, (_, i) => fileEntry(`${i}.txt`));

    await app.drop([
      directoryEntry("My World", [...junk, fileEntry("prefabs.xml")]),
    ]);

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
  });

  it("shows why a dropped folder cannot be read", async () => {
    const app = setup();
    const unreadable = {
      name: "My World",
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (_: unknown, reject: (e: unknown) => void) => {
          reject(new DOMException("folder is gone", "NotFoundError"));
        },
      }),
    } as unknown as FileSystemEntry;

    await expect(app.drop([unreadable])).rejects.toThrow("folder is gone");

    expect(app.dialog).toMatchObject({
      isOpen: true,
      state: "error",
      error: "folder is gone",
    });
    expect(app.handler.isProcessing).toBe(false);
  });

  it.each([
    ["in a folder", (e: FileSystemEntry[]) => [directoryEntry("My World", e)]],
    ["among several files", (e: FileSystemEntry[]) => e],
  ])("names the map file %s that cannot be read", async (_, wrap) => {
    const app = setup();
    const entries = [fileEntry("prefabs.xml"), unreadableEntry("dtm.raw")];

    await expect(app.drop(wrap(entries))).rejects.toThrow();

    expect(app.dialog).toMatchObject({
      isOpen: true,
      state: "error",
      error: "Failed to load dtm.raw: file is gone",
    });
    expect(await app.contents()).toEqual({});
  });

  it("loads the map files even if an unrelated file cannot be read", async () => {
    const app = setup();

    await app.drop([
      directoryEntry("My World", [
        unreadableEntry("main.ttw"),
        fileEntry("dtm.raw"),
        fileEntry("prefabs.xml"),
      ]),
    ]);

    expect(await app.contents()).toEqual({
      "dtm_block.raw.gz": "processed dtm.raw",
      "prefabs.xml": "prefabs.xml",
    });
  });

  it("ignores a subfolder that has the name of a map file", async () => {
    const app = setup();

    await app.drop([
      directoryEntry("My World", [
        directoryEntry("dtm.raw", []),
        fileEntry("prefabs.xml"),
      ]),
    ]);

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
  });

  it("closes the dialog when the drop has no file entry", async () => {
    const app = setup();

    await app.drop([]);

    expect(app.dialog.isOpen).toBe(false);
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

describe("FileHandler: empty files", () => {
  const load = {
    picked: async (
      app: ReturnType<typeof setup>,
      contents: [string, string][],
    ) => {
      app.pick(contents.map(([name, text]) => file(name, "", text)));
      await vi.waitFor(() => {
        expect(app.handler.isProcessing).toBe(false);
      });
    },
    dropped: async (
      app: ReturnType<typeof setup>,
      contents: [string, string][],
    ) => {
      await app
        .drop(contents.map(([name, text]) => fileEntry(name, text)))
        .catch(() => {});
    },
  };

  describe.each(["picked", "dropped"] as const)("%s", (how) => {
    it.each([
      ["prefabs.xml", "prefabs.xml"],
      ["biomes.png", "biomes.png"],
      ["dtm.raw", "dtm_block.raw.gz"],
      ["splat3_processed.png", "splat3.png"],
    ])("refuses an empty %s and stores nothing", async (name, stored) => {
      const before = { [stored]: "old", "map_info.xml": "old" };
      const app = setup(before);

      await load[how](app, [
        ["map_info.xml", "new"],
        [name, ""],
      ]);

      expect(await app.contents()).toEqual(before);
      expect(app.processor.processed).toEqual([]);
      expect(app.updates).toEqual([]);
      expect(app.dialog).toMatchObject({
        isOpen: true,
        state: "error",
        error: `Failed to load ${name}: the file is empty`,
      });
    });

    it("accepts an empty file that is not a map file", async () => {
      const app = setup();

      await load[how](app, [
        ["main.ttw", ""],
        ["prefabs.xml", "x"],
      ]);

      expect(await app.contents()).toEqual({ "prefabs.xml": "x" });
      expect(app.dialog.isOpen).toBe(false);
    });

    it("accepts an empty splat file that its processed version replaces", async () => {
      const app = setup();

      await load[how](app, [
        ["splat3.png", ""],
        ["splat3_processed.png", "new"],
      ]);

      expect(await app.contents()).toEqual({ "splat3.png": "processed new" });
      expect(app.dialog.isOpen).toBe(false);
    });
  });

  it("keeps the selected bundled map, which is still the stored one", async () => {
    const app = setup();

    await load.picked(app, [["prefabs.xml", ""]]);
    expect(app.clearedSelections()).toBe(0);

    await load.picked(app, [["prefabs.xml", "new"]]);
    expect(app.clearedSelections()).toBe(1);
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

describe("FileHandler: splat files that fail", () => {
  const failLoad = async (app: ReturnType<typeof setup>, name: string) => {
    app.processor.failing.add(name);
    await expect(app.drop([fileEntry(name)])).rejects.toThrow(name);
  };

  it.each(["splat3", "splat4"])(
    "does not warn if %s.png fails",
    async (splat) => {
      const app = setup();

      await failLoad(app, `${splat}.png`);

      expect(bodyClasses).toEqual(new Set());
      expect(storedItems).toEqual(new Map());
    },
  );

  it.each([
    ["splat3", "splat3.png"],
    ["splat3", "splat3_processed.png"],
    ["splat4", "splat4.png"],
    ["splat4", "splat4_processed.png"],
  ])(
    "keeps the warning of the stored %s.png if %s fails",
    async (splat, name) => {
      const app = setup();
      await app.drop([fileEntry(`${splat}.png`)]);
      const stored = new Map(storedItems);
      expect(stored.size).toBe(1);

      await failLoad(app, name);

      expect(bodyClasses).toEqual(new Set([`use-${splat}-png`]));
      expect(storedItems).toEqual(stored);
    },
  );

  it("keeps the warning of a splat file that a bundled map cannot replace", async () => {
    const app = setup();
    await app.drop([fileEntry("splat3.png"), fileEntry("splat4.png")]);
    vi.stubGlobal("fetch", (url: string) =>
      Promise.resolve(
        new Response(url, { status: url.endsWith("splat4.png") ? 500 : 200 }),
      ),
    );

    await expect(app.selectBundledMap("Navezgane")).rejects.toThrow(
      "splat4.png",
    );

    expect(bodyClasses).toEqual(new Set(["use-splat4-png"]));
  });

  it("keeps the warning of a splat file that cannot be removed", async () => {
    const app = setup();
    await app.drop([fileEntry("splat3.png"), fileEntry("splat4.png")]);
    app.dir.failing.add("splat4.png");

    app.clickClear();
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
    });

    expect(bodyClasses).toEqual(new Set(["use-splat4-png"]));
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

describe("FileHandler: the workspace lock", () => {
  type App = ReturnType<typeof setup>;
  /** What a draw that is requested now would see once it may read. */
  const contentsForDraw = (app: App) =>
    withWorkspaceLock("shared", () => app.contents());
  const isProcessing = (app: App) =>
    vi.waitFor(() => {
      expect(app.dialog.isOpen).toBe(true);
    });

  it("keeps a draw waiting until every file is stored", async () => {
    const app = setup({ "map_info.xml": "old" });
    const gate = Promise.withResolvers<undefined>();
    app.processor.gate = gate.promise;

    app.pick(["map_info.xml", "biomes.png", "prefabs.xml"].map((n) => file(n)));
    await vi.waitFor(async () => {
      expect(await app.contents()).toEqual({ "map_info.xml": "map_info.xml" });
    });
    const seen = contentsForDraw(app);
    gate.resolve(undefined);

    expect(await seen).toEqual({
      "map_info.xml": "map_info.xml",
      "biomes.png": "processed biomes.png",
      "prefabs.xml": "prefabs.xml",
    });
  });

  it.each([
    [
      "loading",
      (app: App) => {
        app.pick([file("prefabs.xml")]);
      },
      { "prefabs.xml": "prefabs.xml" },
    ],
    [
      "clearing",
      (app: App) => {
        app.clickClear();
      },
      {},
    ],
  ])("waits for a draw before %s", async (_, start, after) => {
    const app = setup({ "prefabs.xml": "old" });

    await withWorkspaceLock("shared", async () => {
      start(app);
      await vi.waitFor(async () => {
        const { pending } = await navigator.locks.query();
        expect(pending).toHaveLength(1);
      });
      expect(await app.contents()).toEqual({ "prefabs.xml": "old" });
    });
    await app.nextUpdate();

    expect(await app.contents()).toEqual(after);
  });

  it.each([
    ["succeeds", []],
    ["fails halfway", ["biomes.png"]],
  ])(
    "lets the listeners read the files after a load that %s",
    async (_, failing) => {
      const app = setup();
      app.processor.failing = new Set(failing);
      const seen: string[][] = [];
      app.handler.addListener(async () => {
        seen.push(Object.keys(await contentsForDraw(app)));
      });

      app.pick([file("prefabs.xml"), file("biomes.png")]);
      await isProcessing(app);
      await vi.waitFor(() => {
        expect(app.handler.isProcessing).toBe(false);
      });

      expect(seen).toEqual([
        failing.length > 0 ? ["prefabs.xml"] : ["prefabs.xml", "biomes.png"],
      ]);
    },
  );

  it("can load again after a load that stored nothing", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");
    await expect(app.drop([fileEntry("biomes.png")])).rejects.toThrow();

    await app.drop([fileEntry("prefabs.xml")]);

    expect(await contentsForDraw(app)).toEqual({
      "prefabs.xml": "prefabs.xml",
    });
  });
});

describe("FileHandler: while and after processing", () => {
  it("shows the progress and refuses another load until it finishes", async () => {
    const app = setup();
    const gate = Promise.withResolvers<undefined>();
    app.processor.gate = gate.promise;
    app.mapNameInput.value = "Current";

    app.pick([file("biomes.png")]);
    await vi.waitFor(() => {
      expect(app.dialog.isOpen).toBe(true);
    });
    expect(app.handler.isProcessing).toBe(true);
    expect(app.dialog.state).toBe("processing");
    expect(app.dialog.progress).toEqual({ "biomes.png": "processing" });

    // WHY: the user can close the dialog with Esc, which does not stop the load.
    app.dialog.close();
    await expect(app.selectBundledMap("Navezgane")).rejects.toThrow(
      "Already processing",
    );
    expect(app.dialog.isOpen).toBe(true);
    expect(app.dialog.state).toBe("processing");
    expect(app.mapNameInput.value).toBe("Current");
    expect(app.handler.isProcessing).toBe(true);

    gate.resolve(undefined);
    await app.nextUpdate();

    expect(await app.contents()).toEqual({
      "biomes.png": "processed biomes.png",
    });
    await vi.waitFor(() => {
      expect(app.handler.isProcessing).toBe(false);
    });
    expect(app.dialog.isOpen).toBe(false);
  });

  it("is processing before the workspace is available", async () => {
    const gate = Promise.withResolvers<undefined>();
    const app = setup({}, async (workspace) => {
      await gate.promise;
      return workspace;
    });

    app.pick([file("prefabs.xml")]);
    expect(app.handler.isProcessing).toBe(true);
    await expect(app.selectBundledMap("Navezgane")).rejects.toThrow(
      "Already processing",
    );
    gate.resolve(undefined);
    await app.nextUpdate();

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
  });

  it("is processing while a dropped folder is being listed", async () => {
    const app = setup();

    const dropped = app.drop([
      directoryEntry("My World", [fileEntry("prefabs.xml")]),
    ]);
    expect(app.handler.isProcessing).toBe(true);
    await dropped;

    expect(app.handler.isProcessing).toBe(false);
  });

  it("shows a file that fails and announces only the files stored before it", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");

    app.pick([
      file("map_info.xml"),
      file("splat3_processed.png"),
      file("biomes.png"),
      file("prefabs.xml"),
    ]);
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
    });

    expect(await app.contents()).toEqual({
      "map_info.xml": "map_info.xml",
      "splat3.png": "processed splat3_processed.png",
    });
    expect(app.updates).toEqual([["map_info.xml", "splat3.png"]]);
    expect(app.dialog).toMatchObject({
      isOpen: true,
      state: "error",
      error: "Failed to load biomes.png: wrong PNG signature",
    });
    expect(app.dialog.progress["biomes.png"]).toBe("processing");
  });

  it("does not announce a file that could not be written", async () => {
    const app = setup();
    app.dir.failing.add("prefabs.xml");

    await expect(
      app.drop([fileEntry("map_info.xml"), fileEntry("prefabs.xml")]),
    ).rejects.toThrow("Failed to load prefabs.xml: storage is broken");

    expect(app.updates).toEqual([["map_info.xml"]]);
  });

  it("announces nothing when the first file fails", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");

    await expect(app.drop([fileEntry("biomes.png")])).rejects.toThrow();

    expect(app.updates).toEqual([]);
  });

  it("shows a map file that cannot be removed and does not announce it", async () => {
    const app = setup({ "biomes.png": "x" });
    app.dir.failing.add("biomes.png");

    app.clickClear();
    await vi.waitFor(() => {
      expect(errors).toHaveLength(1);
    });

    expect(app.updates.flat()).not.toContain("biomes.png");
    expect(app.dialog).toMatchObject({
      isOpen: true,
      state: "error",
      error: "Failed to remove biomes.png: storage is broken",
    });
  });

  it("shows the failed file even if a listener fails too", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");
    app.handler.addListener(() => {
      throw new Error("listener failed");
    });

    await expect(
      app.drop([fileEntry("prefabs.xml"), fileEntry("biomes.png")]),
    ).rejects.toThrow("Failed to load biomes.png");

    expect(app.dialog.error).toContain("Failed to load biomes.png");
    expect(errors).toEqual([new Error("listener failed")]);
  });

  it("shows a listener failure after the files are stored", async () => {
    const app = setup();
    app.handler.addListener(() => {
      throw new Error("listener failed");
    });

    await expect(app.drop([fileEntry("prefabs.xml")])).rejects.toThrow(
      "listener failed",
    );

    expect(app.dialog).toMatchObject({
      isOpen: true,
      state: "error",
      error: "listener failed",
    });
    expect(app.handler.isProcessing).toBe(false);
  });

  it("loads again after the dialog of a failed load is closed", async () => {
    const app = setup();
    app.processor.failing.add("biomes.png");
    await expect(app.drop([fileEntry("biomes.png")])).rejects.toThrow();
    expect(app.handler.isProcessing).toBe(false);

    app.dialog.close();
    await app.drop([fileEntry("prefabs.xml")]);

    expect(await app.contents()).toEqual({ "prefabs.xml": "prefabs.xml" });
    expect(app.updates).toEqual([["prefabs.xml"]]);
    expect(app.dialog.isOpen).toBe(false);
  });
});
