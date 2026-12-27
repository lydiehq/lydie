import { describe, expect, it } from "bun:test";

import type { Store } from "../connections.ts";
import { presentConnectResult, takeConnectFailure } from "./connect-result.ts";
import type { ConnectReply } from "./messages.ts";
import { fromOwnPage } from "./sender.ts";

function setup(browser: { popupIsOpen?: boolean; canOpen?: boolean } = {}) {
  const data = new Map<string, unknown>();
  const store: Store = {
    get: async (key) => data.get(key),
    set: async (key, value) => void data.set(key, value),
    remove: async (key) => void data.delete(key),
  };
  const shown: string[] = [];
  const toolbar = {
    popupIsOpen: async () => browser.popupIsOpen ?? false,
    async openPopup() {
      if (browser.canOpen === false) throw new Error("Could not find an active browser window.");
      shown.push("popup");
    },
    badge: async (text: string) => void shown.push(`badge ${text}`),
  };
  return { store, shown, toolbar };
}

const denied: ConnectReply = { ok: false, reason: "denied", message: "Not open to you yet." };

describe("how signing in ended", () => {
  it("a refusal reopens the popup, which shows it once", async () => {
    const { store, shown, toolbar } = setup();
    await presentConnectResult(denied, "popup", toolbar, store);
    expect(shown).toEqual(["popup"]);
    expect(await takeConnectFailure("settings", store)).toBeNull();
    expect(await takeConnectFailure("popup", store)).toBe("Not open to you yet.");
    expect(await takeConnectFailure("popup", store)).toBeNull();
  });

  it("without a focused window the button gets a badge, and the message waits", async () => {
    const { store, shown, toolbar } = setup({ canOpen: false });
    await presentConnectResult(denied, "popup", toolbar, store);
    expect(shown).toEqual(["badge !"]);
    expect(await takeConnectFailure("popup", store)).toBe("Not open to you yet.");
  });

  it("nothing is kept or opened for a popup still there, or a window the person closed", async () => {
    const open = setup({ popupIsOpen: true });
    await presentConnectResult(denied, "popup", open.toolbar, open.store);
    const closed = setup();
    const cancelled: ConnectReply = { ok: false, reason: "cancelled", message: "Closed." };
    await presentConnectResult(cancelled, "popup", closed.toolbar, closed.store);
    for (const { shown, store } of [open, closed]) {
      expect(shown).toEqual([]);
      expect(await takeConnectFailure("popup", store)).toBeNull();
    }
  });

  it("the settings page's failure stays with the settings page", async () => {
    const { store, shown, toolbar } = setup();
    await presentConnectResult(denied, "settings", toolbar, store);
    expect(shown).toEqual([]);
    expect(await takeConnectFailure("settings", store)).toBe("Not open to you yet.");
  });
});

it("the worker listens to the extension's own pages only", () => {
  const own = { id: "abc", origin: "chrome-extension://abc/" };
  expect(fromOwnPage({ id: "abc", url: "chrome-extension://abc/popup.html" }, own)).toBe(true);
  // The reader's world in a web page has the extension's id too.
  expect(fromOwnPage({ id: "abc", url: "https://example.com/" }, own)).toBe(false);
  expect(fromOwnPage({ id: "other", url: "chrome-extension://abc/popup.html" }, own)).toBe(false);
  expect(fromOwnPage({ id: "abc" }, own)).toBe(false);
});
