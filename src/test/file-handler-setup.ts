// SAFETY: FileHandler only uses the members that these fakes have.
/* oxlint-disable typescript/no-unsafe-type-assertion */
import { FileHandler } from "../index/file-handler.ts";
import { MapDir } from "../lib/storage.ts";
import type { BundledMapHandler } from "../index/bundled-map-handler.ts";
import type { DialogHandler } from "../index/dialog-handler.ts";
import type { DndHandler } from "../index/dnd-handler.ts";
import type { FileProcessorInputMessage } from "../worker/types.ts";
import { getMapFileName, type MapFileName } from "../../lib/map-files.ts";
import { expect, vi } from "vitest";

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

export function setup(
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

export function file(name: string, directory?: string, content = name): File {
  const f = new File([content], name);
  Object.defineProperty(f, "webkitRelativePath", {
    value: directory ? `${directory}/${name}` : "",
  });
  return f;
}

export function fileEntry(name: string, content = name): FileSystemEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (resolve: (f: File) => void) => {
      resolve(new File([content], name));
    },
  } as unknown as FileSystemEntry;
}

export function unreadableEntry(name: string): FileSystemEntry {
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
export function directoryEntry(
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

export function unreadableDirectoryEntry(name: string): FileSystemEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => ({
      readEntries: (_: unknown, reject: (e: unknown) => void) => {
        reject(new DOMException("folder is gone", "NotFoundError"));
      },
    }),
  } as unknown as FileSystemEntry;
}
