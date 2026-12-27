import { afterEach, expect, test } from "bun:test";

import { imageFetcher } from "./image-fetch.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete (globalThis as { chrome?: unknown }).chrome;
});

test("fetching from the tab leaves no abort listener behind", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("CORS");
  }) as unknown as typeof fetch;
  (globalThis as { chrome?: unknown }).chrome = {
    scripting: {
      executeScript: async () => [{ result: { base64: btoa("png"), contentType: "image/png" } }],
    },
  };
  const controller = new AbortController();
  let listeners = 0;
  const add = controller.signal.addEventListener.bind(controller.signal);
  const remove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = ((...args: Parameters<typeof add>) => {
    listeners++;
    add(...args);
  }) as typeof add;
  controller.signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
    listeners--;
    remove(...args);
  }) as typeof remove;
  const fetchImage = imageFetcher(1);
  for (let i = 0; i < 3; i++) {
    const image = await fetchImage("https://images.example/a.png", controller.signal);
    expect(image.contentType).toBe("image/png");
  }
  expect(listeners).toBe(0);
});
