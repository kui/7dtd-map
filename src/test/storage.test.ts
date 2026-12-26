/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { MapDir } from "../lib/storage.ts";
import { describe, expect, it } from "vitest";

/** Like OPFS, shows new content only after its writable is closed. */
class FakeFileHandle {
  kind = "file" as const;
  name: string;
  data = new Blob();
  openWritables = 0;
  constructor(name: string) {
    this.name = name;
  }
  getFile(): Promise<File> {
    return Promise.resolve(new File([this.data], this.name));
  }
  createWritable(): Promise<FileSystemWritableFileStream> {
    const parts: BlobPart[] = [];
    this.openWritables++;
    const stream = new WritableStream<BlobPart>({
      write: (part) => {
        parts.push(part);
      },
      close: () => {
        this.data = new Blob(parts);
        this.openWritables--;
      },
      abort: () => {
        this.openWritables--;
      },
    });
    const write = async (part: BlobPart) => {
      const writer = stream.getWriter();
      try {
        await writer.write(part);
      } finally {
        writer.releaseLock();
      }
    };
    return Promise.resolve(
      Object.assign(stream, { write }) as FileSystemWritableFileStream,
    );
  }
}

/**
 * Minimal in-memory FileSystemDirectoryHandle covering the parts of the
 * API that MapDir touches. Anything MapDir doesn't touch is left as a
 * stub.
 */
class FakeDirHandle {
  kind = "directory" as const;
  name = "workspace";
  files = new Map<string, FakeFileHandle>();

  getFileHandle(name: string, opts?: { create?: boolean }) {
    const existing = this.files.get(name);
    if (existing) return Promise.resolve(existing);
    if (opts?.create) {
      const h = new FakeFileHandle(name);
      this.files.set(name, h);
      return Promise.resolve(h);
    }
    return Promise.reject(new DOMException(`No file ${name}`, "NotFoundError"));
  }
  async *keys(): AsyncIterableIterator<string> {
    for (const name of this.files.keys()) {
      yield name;
    }
  }
  removeEntry(name: string) {
    const file = this.files.get(name);
    if (!file) {
      return Promise.reject(
        new DOMException(`No file ${name}`, "NotFoundError"),
      );
    }
    if (file.openWritables > 0) {
      return Promise.reject(
        new DOMException(`${name} is open`, "NoModificationAllowedError"),
      );
    }
    this.files.delete(name);
    return Promise.resolve();
  }
}

function buildMapDir() {
  const fake = new FakeDirHandle();
  const dir = new MapDir(fake as unknown as FileSystemDirectoryHandle);
  return { dir, fake };
}

describe("MapDir", () => {
  it("returns null from get() when the file does not exist", async () => {
    const { dir } = buildMapDir();
    expect(await dir.get("biomes.png")).toBeNull();
  });

  it("returns null from get() while a put() has not written the file yet", async () => {
    const { dir } = buildMapDir();
    await dir.write("biomes.png", async (writable) => {
      expect(await dir.get("biomes.png")).toBeNull();
      await writable.close();
    });
  });

  it("put() persists data that can be read back via get()", async () => {
    const { dir } = buildMapDir();
    const payload = new TextEncoder().encode("hello").buffer;
    await dir.put("map_info.xml", payload);
    const file = await dir.get("map_info.xml");
    expect(file).not.toBeNull();
    expect(await file!.text()).toBe("hello");
  });

  it("size() reports the byte length of a stored file", async () => {
    const { dir } = buildMapDir();
    const payload = new TextEncoder().encode("hi!").buffer;
    await dir.put("map_info.xml", payload);
    expect(await dir.size("map_info.xml")).toBe(3);
  });

  it("remove() deletes the entry from the underlying directory", async () => {
    const { dir, fake } = buildMapDir();
    const payload = new TextEncoder().encode("bye").buffer;
    await dir.put("map_info.xml", payload);
    expect(fake.files.has("map_info.xml")).toBe(true);
    await dir.remove("map_info.xml");
    expect(fake.files.has("map_info.xml")).toBe(false);
    expect(await dir.get("map_info.xml")).toBeNull();
  });

  it("list() returns the set of stored file names", async () => {
    const { dir } = buildMapDir();
    expect(await dir.list()).toEqual(new Set());
    await dir.put("map_info.xml", new TextEncoder().encode("a").buffer);
    await dir.put("biomes.png", new TextEncoder().encode("b").buffer);
    expect(await dir.list()).toEqual(new Set(["map_info.xml", "biomes.png"]));
  });

  it("name proxies to the underlying handle", () => {
    const { dir, fake } = buildMapDir();
    expect(dir.name).toBe(fake.name);
  });
});

describe("MapDir: a write that fails", () => {
  const failures: [
    string,
    (writable: FileSystemWritableFileStream) => Promise<void>,
  ][] = [
    ["before it touches the stream", () => Promise.reject(new Error("boom"))],
    [
      "after a part is written",
      async (writable) => {
        await writable.write("partial");
        throw new Error("boom");
      },
    ],
    [
      "in a pipe that aborts the stream",
      (writable) =>
        new ReadableStream<Uint8Array>({
          pull: (controller) => {
            controller.error(new Error("boom"));
          },
        }).pipeTo(writable),
    ],
  ];

  it.each(failures)("%s keeps the earlier file", async (_, fill) => {
    const { dir } = buildMapDir();
    await dir.put("biomes.png", new Blob(["old"]));

    await expect(dir.write("biomes.png", fill)).rejects.toThrow("boom");

    expect(await (await dir.get("biomes.png"))?.text()).toBe("old");
  });

  it.each(failures)("%s leaves no new file", async (_, fill) => {
    const { dir } = buildMapDir();

    await expect(dir.write("biomes.png", fill)).rejects.toThrow("boom");

    expect(await dir.list()).toEqual(new Set());
  });

  it("removes an empty file that was there before", async () => {
    const { dir, fake } = buildMapDir();
    await fake.getFileHandle("biomes.png", { create: true });

    await expect(
      dir.write("biomes.png", () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");

    expect(await dir.list()).toEqual(new Set());
  });

  it("leaves no new file if the writable cannot be opened", async () => {
    const { dir, fake } = buildMapDir();
    const handle = await fake.getFileHandle("biomes.png", { create: true });
    handle.createWritable = () => Promise.reject(new Error("no writable"));

    await expect(dir.put("biomes.png", new Blob(["x"]))).rejects.toThrow(
      "no writable",
    );

    expect(await dir.list()).toEqual(new Set());
  });

  it("reports the first error if the cleanup fails too", async () => {
    const { dir, fake } = buildMapDir();
    fake.removeEntry = () => Promise.reject(new Error("cannot remove"));

    await expect(
      dir.write("biomes.png", (writable) => {
        writable.abort = () => Promise.reject(new Error("cannot abort"));
        return Promise.reject(new Error("boom"));
      }),
    ).rejects.toThrow("boom");
  });
});

describe("MapDir.remove() idempotency", () => {
  it("swallows NotFoundError so bulk clears stay idempotent", async () => {
    const { dir } = buildMapDir();
    await expect(dir.remove("biomes.png")).resolves.toBeUndefined();
  });

  it("rethrows other DOMExceptions", async () => {
    const fake = {
      removeEntry: () =>
        Promise.reject(
          new DOMException("denied", "NoModificationAllowedError"),
        ),
    } as unknown as FileSystemDirectoryHandle;
    const dir = new MapDir(fake);
    await expect(dir.remove("biomes.png")).rejects.toThrow(DOMException);
  });

  it("rethrows non-DOMException errors", async () => {
    const fake = {
      removeEntry: () => Promise.reject(new TypeError("boom")),
    } as unknown as FileSystemDirectoryHandle;
    const dir = new MapDir(fake);
    await expect(dir.remove("biomes.png")).rejects.toThrow(TypeError);
  });
});

describe("MapDir.put() resource handling", () => {
  it("reports why write() failed (Blob path)", async () => {
    // WHY: a real stream whose write() failed also rejects close(), with another error.
    const stream = new WritableStream<Blob>({
      write: () => Promise.reject(new Error("disk full")),
    });
    const writer = stream.getWriter();
    writer.closed.catch(() => {});
    const writable = {
      write: (data: Blob) => writer.write(data),
      close: () => writer.close(),
      abort: () => writer.abort(),
    } as unknown as FileSystemWritableFileStream;
    const fileHandle = {
      createWritable: () => Promise.resolve(writable),
    } as unknown as FileSystemFileHandle;
    const dirHandle = {
      getFileHandle: () => Promise.resolve(fileHandle),
    } as unknown as FileSystemDirectoryHandle;
    const dir = new MapDir(dirHandle);

    await expect(dir.put("biomes.png", new Blob(["x"]))).rejects.toThrow(
      "disk full",
    );
  });

  it("does not double-close on the ReadableStream path", async () => {
    let closeCount = 0;
    const writable = new WritableStream<Uint8Array>({
      write() {},
      close() {
        closeCount += 1;
      },
    });
    const fileHandle = {
      createWritable: () => Promise.resolve(writable),
    } as unknown as FileSystemFileHandle;
    const dirHandle = {
      getFileHandle: () => Promise.resolve(fileHandle),
    } as unknown as FileSystemDirectoryHandle;
    const dir = new MapDir(dirHandle);

    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });

    await dir.put("biomes.png", source);
    // INVARIANT: MapDir must not call close() on the writable because pipeTo already closes it exactly once.
    expect(closeCount).toBe(1);
  });
});
