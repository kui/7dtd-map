import { runOneshotWorker } from "../lib/oneshot-worker.ts";
import { handleOneshotWorker } from "../worker/lib/oneshot-worker.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Runs `main` behind both sides of the framework, without a real thread. */
function run<T>(
  main: (input: string) => T,
  getTransfer?: (value: T) => Transferable[],
): Promise<T> {
  let reply: (event: { data: unknown }) => void = () => {};
  const scope = {
    onmessage: (_: { data: string }) => {},
    postMessage: (data: unknown, options: StructuredSerializeOptions) => {
      reply({ data: structuredClone(data, options) });
    },
    close: () => {},
  };
  vi.stubGlobal("self", scope);
  handleOneshotWorker(main, getTransfer);
  return runOneshotWorker<string, T>(
    {
      addEventListener: (type: string, listener: typeof reply) => {
        if (type === "message") reply = listener;
      },
      postMessage: (data: string) => {
        scope.onmessage({ data });
      },
      terminate: () => {},
    } as unknown as Worker,
    "input",
  );
}

describe("one-shot worker", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resolves to the value that the worker returned", async () => {
    await expect(run((input) => `${input} done`)).resolves.toBe("input done");
  });

  it("moves the transferred buffers instead of copying them", async () => {
    const bytes = new Uint8Array([1, 2, 3]);

    const received = await run(
      () => bytes,
      (value) => [value.buffer],
    );

    expect(received).toEqual(new Uint8Array([1, 2, 3]));
    expect(bytes.byteLength).toBe(0);
  });

  it("rejects with the message of the error thrown in the worker", async () => {
    const error = new Error("wrong PNG signature");

    await expect(
      run(() => {
        throw error;
      }),
    ).rejects.toThrow(/^wrong PNG signature$/);

    expect(console.error).toHaveBeenCalledWith("%o", error);
  });

  it("rejects with the text of a thrown value that is not an Error", async () => {
    await expect(
      run(() => {
        // oxlint-disable-next-line typescript/only-throw-error
        throw "out of memory";
      }),
    ).rejects.toThrow(/^out of memory$/);
  });
});
