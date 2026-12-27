import { afterEach, expect, test } from "bun:test";

import { readTab } from "./tab.ts";

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

test("a page that never finishes loading becomes a bookmark of its tab", async () => {
  (globalThis as { chrome?: unknown }).chrome = {
    scripting: { executeScript: () => new Promise(() => {}) },
  };
  const tab = { id: 1, url: "https://example.com/a?utm_source=x", title: " Slow page " };
  const read = await readTab(tab, 10);
  expect(read).toMatchObject({
    kind: "page",
    unread: true,
    page: { title: "Slow page", url: "https://example.com/a" },
  });
});
