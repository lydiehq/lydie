import { afterEach, expect, test } from "bun:test";

import { StorageError } from "./attachments.ts";
import { pageLifecycle, xhrPut } from "./browser.ts";
import { createCollab } from "./collab/collab.ts";
import { createMemoryYjsPersistence } from "./collab/persistence.ts";

// As much of a page as is asked for. Bun has none.
const before = { document: globalThis.document, XMLHttpRequest: globalThis.XMLHttpRequest };
afterEach(() => void Object.assign(globalThis, before));

function page() {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.assign(globalThis, { document });
  return document;
}

for (const ending of ["goes away", "is hidden"])
  test(`what was typed last is stored when the page ${ending}`, async () => {
    const document = page();
    const persistence = createMemoryYjsPersistence();
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence,
      gate: () => new Promise(() => {}),
      flushMs: 60_000,
      lifecycle: pageLifecycle,
    });
    const doc = collab.open("a");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "typed");
    document.dispatchEvent(new Event("visibilitychange"));
    await Bun.sleep(1);
    expect(await persistence.load("a")).toHaveLength(0);
    if (ending === "is hidden") {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    } else dispatchEvent(new Event("pagehide"));
    await Bun.sleep(1);
    expect(await persistence.load("a")).toHaveLength(1);
    await collab.close();
  });

test("a page is not listened to any more once it is let go of", () => {
  const document = page();
  let times = 0;
  const off = pageLifecycle.onHidden(() => times++);
  dispatchEvent(new Event("pagehide"));
  off();
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  dispatchEvent(new Event("pagehide"));
  expect(times).toBe(1);
});

test("an upload says how far it is, and its refusal is one of the storage", async () => {
  let status = 200;
  class Request {
    status = 0;
    upload: { onprogress?(event: object): void } = {};
    onload?(): void;
    open() {}
    setRequestHeader() {}
    send() {
      this.upload.onprogress?.({ loaded: 1, total: 2 });
      this.status = status;
      this.onload?.();
    }
  }
  Object.assign(globalThis, { XMLHttpRequest: Request });
  const target = { method: "PUT", url: "http://storage.test", headers: {}, expiresAt: "" } as const;
  const told: number[][] = [];
  await xhrPut(target, new Uint8Array(2), (...at) => told.push(at));
  expect(told).toEqual([[1, 2]]);
  status = 403;
  const refused = await xhrPut(target, new Uint8Array(2), () => {}).catch(
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(StorageError);
});
