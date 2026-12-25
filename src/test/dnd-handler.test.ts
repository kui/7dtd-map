import { createDragCounter, DndHandler } from "../index/dnd-handler.ts";
import type { DialogHandler } from "../index/dialog-handler.ts";
import { describe, expect, it } from "vitest";

describe("createDragCounter", () => {
  it("returns true on the matching final leave", () => {
    const c = createDragCounter();
    c.enter();
    expect(c.leave()).toBe(true);
  });

  it("does not signal the final leave on nested boundary crossings", () => {
    const c = createDragCounter();
    c.enter();
    c.enter();
    c.enter();
    expect(c.leave()).toBe(false);
    expect(c.leave()).toBe(false);
    expect(c.leave()).toBe(true);
  });

  it("clamps to zero so spurious extra leaves do not go negative", () => {
    const c = createDragCounter();
    c.enter();
    expect(c.leave()).toBe(true);
    // WHY: browsers can fire an extra dragleave after drop.
    expect(c.leave()).toBe(true);
    c.enter();
    c.enter();
    expect(c.leave()).toBe(false);
  });

  it("reset() returns the counter to the idle state", () => {
    const c = createDragCounter();
    c.enter();
    c.enter();
    c.reset();
    c.enter();
    expect(c.leave()).toBe(true);
  });
});

function setup() {
  const target = new EventTarget();
  const dialog = {
    isOpen: false,
    state: "processing",
    open() {
      this.isOpen = true;
    },
    close() {
      this.isOpen = false;
    },
  };
  const app = { dialog, processing: false, drops: [] as string[][], fire };
  const handler = new DndHandler(
    { dragovered: target as unknown as HTMLElement },
    dialog as unknown as DialogHandler,
    () => app.processing,
  );
  handler.addListener(({ files }) => app.drops.push(files.map((f) => f.name)));

  function fire(type: string, types = ["Files"]) {
    const dataTransfer = {
      types,
      dropEffect: "unset",
      items: [{ webkitGetAsEntry: () => ({ name: "prefabs.xml" }) }],
    };
    const event = new Event(type, { cancelable: true });
    target.dispatchEvent(Object.assign(event, { dataTransfer }));
    return {
      prevented: event.defaultPrevented,
      dropEffect: dataTransfer.dropEffect,
    };
  }
  return app;
}

describe("DndHandler", () => {
  it("shows the drop instructions until the drag leaves the page", () => {
    const app = setup();

    app.fire("dragenter");
    expect(app.dialog).toMatchObject({ isOpen: true, state: "dragover" });
    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(true);
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(false);
  });

  it("passes the dropped entries on and is ready for the next drag", () => {
    const app = setup();

    app.fire("dragenter");
    app.fire("dragenter");
    expect(app.fire("dragover")).toEqual({
      prevented: true,
      dropEffect: "copy",
    });
    expect(app.fire("drop").prevented).toBe(true);
    expect(app.drops).toEqual([["prefabs.xml"]]);

    app.dialog.close();
    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(false);
  });

  it("ignores a drag without files", () => {
    const app = setup();

    app.fire("dragenter", ["text/plain"]);
    expect(app.dialog.isOpen).toBe(false);
    expect(app.fire("dragover", ["text/plain"]).prevented).toBe(false);
    expect(app.fire("drop", ["text/plain"]).prevented).toBe(false);
    expect(app.drops).toEqual([]);
  });

  it("keeps the progress and refuses the drop while processing", () => {
    const app = setup();
    app.processing = true;
    app.dialog.open();

    app.fire("dragenter");
    expect(app.dialog).toMatchObject({ isOpen: true, state: "processing" });
    // WHY: the browser opens a dropped file, leaving the page, unless both events are canceled.
    expect(app.fire("dragover")).toEqual({
      prevented: true,
      dropEffect: "none",
    });
    expect(app.fire("drop").prevented).toBe(true);
    expect(app.drops).toEqual([]);

    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog).toMatchObject({ isOpen: true, state: "processing" });

    app.fire("dragenter");
    app.fire("drop");
    app.processing = false;
    app.dialog.close();
    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(false);
  });

  it("does not open a dialog while processing without one", () => {
    const app = setup();
    app.processing = true;

    app.fire("dragenter");

    expect(app.dialog).toMatchObject({ isOpen: false, state: "processing" });
  });

  it("shows the drop instructions when processing ends in the middle of a drag", () => {
    const app = setup();
    app.processing = true;
    app.dialog.open();
    app.fire("dragenter");
    app.processing = false;
    app.dialog.close();

    // WHY: closing the dialog changes the element under the cursor.
    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog).toMatchObject({ isOpen: true, state: "dragover" });
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(false);
  });

  it("keeps the progress when processing starts in the middle of a drag", () => {
    const app = setup();
    app.fire("dragenter");
    app.processing = true;

    // WHY: the instructions stay on screen while a dropped folder is listed.
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(true);

    app.processing = false;
    app.dialog.close();
    app.fire("dragenter");
    app.fire("dragleave");
    expect(app.dialog.isOpen).toBe(false);
  });

  it("keeps an error on screen during a drag", () => {
    const app = setup();
    app.dialog.state = "error";
    app.dialog.open();

    app.fire("dragenter");
    app.fire("dragleave");

    expect(app.dialog).toMatchObject({ isOpen: true, state: "error" });
  });
});
