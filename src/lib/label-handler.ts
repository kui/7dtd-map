import type { Language } from "./labels.ts";
import { LabelHolder, LANGUAGES, resolveLanguage } from "./labels.ts";
import { isOneOf } from "../../lib/type-guards.ts";
import * as events from "./events.ts";

interface Doms {
  language: HTMLSelectElement;
}

interface EventMessage {
  lang: Language;
}

export class LabelHandler {
  #doms: Doms;
  #listener = new events.ListenerManager<EventMessage>();
  #holder: LabelHolder;

  constructor(
    doms: Doms,
    labelsBaseUrl: string,
    navigatorLanguages: readonly string[],
  ) {
    this.#doms = doms;
    this.#holder = new LabelHolder(labelsBaseUrl, navigatorLanguages);
    this.#buildSelectOptions();
    // WHY: on Back, the browser restores the old select value after this constructor and fires no change event.
    this.#doms.language.autocomplete = "off";
    const stored = localStorage.getItem("language");
    // WHY: resolve and apply the initial language synchronously so callers can pull it via labelHandler.language / holder right after construction. Subscribers via addListener() only receive subsequent user changes.
    this.#commitLanguage(
      stored !== null && isOneOf(LANGUAGES, stored)
        ? stored
        : resolveLanguage(navigatorLanguages),
    );
    this.#doms.language.addEventListener("change", () => {
      const lang = this.language;
      if (lang === this.#holder.language) return;
      this.#commitLanguage(lang);
      this.#listener.dispatchNoAwait({ lang });
    });
  }

  #buildSelectOptions() {
    const existingLangs = new Set(
      Array.from(this.#doms.language.options).map((o) => o.value),
    );
    for (const lang of LANGUAGES) {
      if (existingLangs.has(lang)) continue;
      const option = document.createElement("option");
      option.textContent = lang;
      this.#doms.language.appendChild(option);
    }
  }

  #commitLanguage(lang: Language) {
    this.#doms.language.value = lang;
    this.#holder.language = lang;
    localStorage.setItem("language", lang);
  }

  addListener(fn: (m: EventMessage) => void | Promise<void>) {
    this.#listener.addListener(fn);
  }

  get language(): Language {
    const { value } = this.#doms.language;
    return isOneOf(LANGUAGES, value) ? value : LabelHolder.DEFAULT_LANGUAGE;
  }

  get holder(): LabelHolder {
    return this.#holder;
  }
}
