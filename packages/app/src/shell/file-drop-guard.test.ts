import { describe, expect, test } from "bun:test";

import { refuseStrayFiles } from "./file-drop-guard.ts";

function drag(type: string, types: string[], prevented = false) {
  const event = {
    type,
    defaultPrevented: prevented,
    dataTransfer: { types, dropEffect: "copy" as DataTransfer["dropEffect"] },
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
}

describe("refuseStrayFiles", () => {
  test("a file dragged where nothing takes it is refused, and its drop does nothing", () => {
    const over = drag("dragover", ["Files"]);
    refuseStrayFiles(over);
    expect(over.defaultPrevented).toBeTrue();
    expect(over.dataTransfer.dropEffect).toBe("none");
    const drop = drag("drop", ["Files"]);
    refuseStrayFiles(drop);
    expect(drop.defaultPrevented).toBeTrue();
  });

  test("leaves alone what something took, and drags that are not files", () => {
    const taken = drag("dragover", ["Files"], true);
    refuseStrayFiles(taken);
    expect(taken.dataTransfer.dropEffect).toBe("copy");
    const text = drag("dragover", ["text/plain"]);
    refuseStrayFiles(text);
    expect(text.defaultPrevented).toBeFalse();
  });
});
