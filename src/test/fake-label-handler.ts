import { ListenerManager } from "../lib/events.ts";
import { Labels, type Language } from "../lib/labels.ts";

/** Labels of a language stay pending until the test calls `load()`. */
export class FakeLabelHandler {
  #language: Language = "english";
  #labels = new Map<Language, PromiseWithResolvers<Labels>>();
  #listeners = new ListenerManager<{ lang: Language }>();

  readonly holder = { get: () => this.#pending(this.#language).promise };

  addListener(fn: (m: { lang: Language }) => unknown) {
    this.#listeners.addListener(fn);
  }

  change(lang: Language) {
    this.#language = lang;
    this.#listeners.dispatchNoAwait({ lang });
  }

  load(lang: Language, labels: Record<string, string>) {
    this.#pending(lang).resolve(
      new Labels(new Map(Object.entries(labels)), new Map()),
    );
  }

  #pending(lang: Language) {
    const pending = this.#labels.get(lang) ?? Promise.withResolvers<Labels>();
    this.#labels.set(lang, pending);
    return pending;
  }
}

/** Lets code under test run through awaits whose promises are resolved. */
export async function flush() {
  await new Promise((resolve) => setTimeout(resolve));
}
