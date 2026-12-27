import type { MapFileName } from "../../lib/map-files.ts";

/**
 * Expected directory structure within the Origin Private File System (OPFS).
 *
 * ```
 * (OPFS root)
 * ├── maps/
 * │   └── <map-name>/       # One directory per map/world
 * │       └── <map-files>   # Files defined by MapFileName (e.g., biomes.png, prefabs.xml, ...)
 * └── workspace/            # Temporary working directory
 *     └── <map-files>       # Files defined by MapFileName
 * ```
 */

const MAPS_DIR = "maps";
const WORKSPACE_DIR = "workspace";

export async function* listMapDirs(): AsyncIterable<MapDir> {
  const worlds = await mapsDir();
  for await (const entry of worlds.values()) {
    if (isDirectory(entry)) yield new MapDir(entry);
  }
}

function isDirectory(
  entry: FileSystemHandle,
): entry is FileSystemDirectoryHandle {
  return entry.kind === "directory";
}

export async function mapDir(name: string): Promise<MapDir> {
  const worlds = await mapsDir();
  return new MapDir(await worlds.getDirectoryHandle(name, { create: true }));
}

export async function workspaceDir(): Promise<MapDir> {
  const root = await navigator.storage.getDirectory();
  return new MapDir(
    await root.getDirectoryHandle(WORKSPACE_DIR, { create: true }),
  );
}

/**
 * Runs `task` while no other tab or worker holds a conflicting lock on the
 * workspace. Not reentrant: `task` must not wait for code that locks it too.
 */
export function withWorkspaceLock<T>(
  mode: LockMode,
  task: () => Promise<T>,
): Promise<T> {
  return navigator.locks.request(WORKSPACE_DIR, { mode }, task);
}

async function mapsDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(MAPS_DIR, { create: true });
}

export class MapDir {
  #dir: FileSystemDirectoryHandle;

  constructor(dir: FileSystemDirectoryHandle) {
    this.#dir = dir;
  }

  get name(): string {
    return this.#dir.name;
  }

  async put(
    name: MapFileName,
    data: ArrayBuffer | Blob | ReadableStream<Uint8Array>,
  ) {
    console.debug("put", name);
    await this.write(name, async (writable) => {
      if (data instanceof ArrayBuffer || data instanceof Blob) {
        // INVARIANT: a failed write() already errors the stream; close() would then throw a different error and hide the cause.
        await writable.write(data);
        await writable.close();
      } else {
        // INVARIANT: do not close() again here because pipeTo already closes the writable (preventClose defaults to false).
        await data.pipeTo(writable);
      }
    });
  }

  /** `fill` must close the writable. If it fails, the earlier file stays. */
  async write(
    name: MapFileName,
    fill: (writable: FileSystemWritableFileStream) => Promise<void>,
  ) {
    const file = await this.#dir.getFileHandle(name, { create: true });
    let writable: FileSystemWritableFileStream | undefined;
    try {
      writable = await file.createWritable();
      await fill(writable);
    } catch (e) {
      // WHY: OPFS does not remove a file that still has an open writable.
      await writable?.abort().catch(() => {});
      await this.#removeIfEmpty(name).catch(() => {});
      throw e;
    }
  }

  // WHY: getFileHandle() creates a zero-byte entry, which breaks every later page load if a failed write leaves it (#246).
  async #removeIfEmpty(name: MapFileName) {
    if ((await this.size(name)) === 0) await this.remove(name);
  }

  async get(name: MapFileName): Promise<File | null> {
    console.debug("get", name);
    try {
      const handle = await this.#dir.getFileHandle(name);
      const file = await handle.getFile();
      // WHY: a file shows as 0 bytes until its first writable closes, and readers without the workspace lock (e.g. the DTM worker) must see it as absent.
      // INVARIANT: no writer stores an empty map file. See https://github.com/kui/7dtd-map/issues/202
      return file.size === 0 ? null : file;
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === "NotFoundError") {
        return null;
      }
      throw e;
    }
  }

  async size(name: MapFileName): Promise<number> {
    const file = await this.#dir.getFileHandle(name);
    return (await file.getFile()).size;
  }

  async list(): Promise<Set<string>> {
    const names = new Set<string>();
    for await (const name of this.#dir.keys()) {
      names.add(name);
    }
    return names;
  }

  async remove(name: MapFileName) {
    try {
      await this.#dir.removeEntry(name);
    } catch (e: unknown) {
      // WHY: treat removal as idempotent so bulk clears (e.g. FileHandler#clear) do not abort halfway through when an entry is already gone.
      if (e instanceof DOMException && e.name === "NotFoundError") {
        return;
      }
      throw e;
    }
  }
}
