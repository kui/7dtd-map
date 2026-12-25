import { isOneOf } from "../../lib/type-guards.ts";
import { requireNonnull, requireType } from "../lib/utils.ts";

const STATUS = ["dragover", "processing", "error"] as const;

interface Doms {
  dialog: HTMLDialogElement;
  processingFiles: HTMLUListElement;
  errorMessage: HTMLElement;
}

export class DialogHandler {
  #doms: Doms;
  #radioList: RadioNodeList;

  constructor(doms: Doms) {
    this.#doms = doms;
    this.#radioList = requireType(
      requireNonnull(
        requireType(
          doms.dialog.querySelector("#dialog-active"),
          HTMLFormElement,
        ).elements.namedItem("active-section"),
        () => "Unexpected dialog content",
      ),
      RadioNodeList,
    );
  }

  open() {
    this.#doms.dialog.showModal();
  }

  close() {
    this.#doms.dialog.close();
  }

  showError(message: string) {
    this.#doms.errorMessage.textContent = message;
    this.state = "error";
    this.open();
  }

  createProgression(taskNames: string[]): FileProgressionIndicator {
    this.#doms.processingFiles.innerHTML = "";
    const indicator = new FileProgressionIndicator(taskNames);
    this.#doms.processingFiles.append(...indicator.liList);
    return indicator;
  }

  get state() {
    const { value } = this.#radioList;
    if (isOneOf(STATUS, value)) return value;
    throw Error(`Unexpected state: ${value}`);
  }
  set state(state: (typeof STATUS)[number]) {
    this.#radioList.value = state;
  }

  get isOpen() {
    return this.#doms.dialog.open;
  }
}

const TERMINATED_STATES = ["completed", "skipped"] as const;

export class FileProgressionIndicator {
  /**
   * Direct name-to-`<li>` lookup. Avoids scanning by `textContent`,
   * which is fragile under i18n, whitespace differences, or duplicate
   * task names.
   */
  #liByName = new Map<string, HTMLLIElement>();
  #liList: HTMLLIElement[] = [];

  constructor(taskNames: string[]) {
    for (const taskName of taskNames) {
      const li = document.createElement("li");
      li.textContent = taskName;
      li.classList.add("processing");
      this.#liList.push(li);
      // INVARIANT: the first occurrence wins so setState is deterministic when duplicate task names appear.
      if (!this.#liByName.has(taskName)) this.#liByName.set(taskName, li);
    }
  }

  setState(taskName: string, state: (typeof TERMINATED_STATES)[number]) {
    const li = this.#liByName.get(taskName);
    if (li) {
      li.classList.replace("processing", state);
      console.log(state, taskName);
    }
    if (this.isAllCompleted) console.log("All completed");
  }

  get isAllCompleted() {
    return this.#liList.every((li) =>
      TERMINATED_STATES.find((state) => li.classList.contains(state)),
    );
  }

  get liList() {
    return this.#liList;
  }
}
