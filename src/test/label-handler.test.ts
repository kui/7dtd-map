import { LabelHandler } from "../lib/label-handler.ts";
import { LANGUAGES } from "../lib/labels.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Minimal <option> stand-in for LabelHandler#buildSelectOptions and the
 * change event flow. Only the members that LabelHandler reads or writes
 * are implemented.
 */
class FakeOption {
  #explicitValue: string | null = null;
  textContent = "";
  /**
   * Mirrors HTMLOptionElement: when `value` has not been assigned
   * explicitly, reading it returns `textContent`.
   */
  get value(): string {
    return this.#explicitValue ?? this.textContent;
  }
  set value(v: string) {
    this.#explicitValue = v;
  }
}
class FakeSelect extends EventTarget {
  options: FakeOption[] = [];
  #value = "";
  appendChild(option: FakeOption) {
    this.options.push(option);
    if (this.#value === "") this.#value = option.value;
    return option;
  }
  get value() {
    return this.#value;
  }
  set value(v: string) {
    this.#value = v;
  }
}

class FakeLocalStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
  key() {
    return null;
  }
  get length() {
    return this.data.size;
  }
}

let storage: FakeLocalStorage;

describe("LabelHandler", () => {
  beforeEach(() => {
    storage = new FakeLocalStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag === "option") return new FakeOption();
        throw new Error(`Unexpected createElement: ${tag}`);
      },
    });
    // WHY: LabelHolder eagerly kicks off background fetches in its constructor, so fetch must be stubbed before every LabelHandler build.
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("{}", {
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("populates the <select> with all supported languages", () => {
    const sel = new FakeSelect();
    new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["en"],
    );
    const values = sel.options.map((o) => o.value);
    for (const lang of LANGUAGES) {
      expect(values).toContain(lang);
    }
  });

  it("seeds the select value from navigator language when no localStorage entry", () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["ja"],
    );
    expect(h.language).toBe("japanese");
  });

  it("seeds the select value from localStorage when set", () => {
    storage.setItem("language", "french");
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["en"],
    );
    expect(h.language).toBe("french");
  });

  it("falls back to navigator language when localStorage holds an unknown language", () => {
    storage.setItem("language", "klingon");
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["ja"],
    );
    expect(h.language).toBe("japanese");
    expect(storage.getItem("language")).toBe("japanese");
  });

  it("reads an unknown select value as the default language", () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["ja"],
    );
    sel.value = "klingon";
    expect(h.language).toBe("english");
  });

  it("does not fire the listener during construction", async () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["ja"],
    );
    const received: string[] = [];
    h.addListener((m) => {
      received.push(m.lang);
    });
    // WHY: yield a macrotask so any deferred listener dispatch would have fired by the time we assert on `received`.
    await new Promise((r) => setTimeout(r, 0));
    expect(received).toEqual([]);
    expect(h.language).toBe("japanese");
  });

  it("change event persists to localStorage and dispatches to listeners", async () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["en"],
    );
    const received: string[] = [];
    h.addListener((m) => {
      received.push(m.lang);
    });

    sel.value = "german";
    sel.dispatchEvent(new Event("change"));
    // WHY: dispatchNoAwait defers listener execution, so a macrotask yield is required before asserting on the received messages.
    await new Promise((r) => setTimeout(r, 0));

    expect(storage.getItem("language")).toBe("german");
    expect(received).toContain("german");
  });

  it("dispatches a language that another tab has already stored", async () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["en"],
    );
    const received: string[] = [];
    h.addListener((m) => {
      received.push(m.lang);
    });

    storage.setItem("language", "german");
    sel.value = "german";
    sel.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 0));

    expect(received).toEqual(["german"]);
  });

  it("does not dispatch a change event that keeps the language of this page", async () => {
    const sel = new FakeSelect();
    const h = new LabelHandler(
      { language: sel as unknown as HTMLSelectElement },
      "/labels",
      ["en"],
    );
    const received: string[] = [];
    h.addListener((m) => {
      received.push(m.lang);
    });

    storage.setItem("language", "german");
    sel.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 0));

    expect(received).toEqual([]);
  });
});
