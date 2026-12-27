import { afterEach, expect, test } from "bun:test";

import { MAX_IMAGE_BYTES } from "../images.ts";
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

// The popup's own fetch is refused; the injected function then runs with the tab's.
function tabFetch(inTab: (init: RequestInit) => Promise<Response>, timeoutMs?: number) {
  let asked = 0;
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    if (asked++ === 0) throw new TypeError("CORS");
    return inTab(init);
  }) as unknown as typeof fetch;
  (globalThis as { chrome?: unknown }).chrome = {
    scripting: {
      executeScript: async ({
        func,
        args,
      }: {
        func: (...a: unknown[]) => unknown;
        args: unknown[];
      }) => [{ result: await func(args[0], args[1], timeoutMs ?? args[2]) }],
    },
  };
  return imageFetcher(1)("https://images.example/a.png", new AbortController().signal);
}

function endless(headers?: Record<string, string>) {
  const chunk = new Uint8Array(1024 * 1024);
  const seen = { chunks: 0 };
  const body = new ReadableStream({
    pull(controller) {
      seen.chunks++;
      controller.enqueue(chunk);
    },
  });
  return { seen, response: new Response(body, { headers }) };
}

test("the tab's fetch returns the bytes", async () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
  const image = await tabFetch(async () => new Response(bytes));
  expect(image.bytes).toEqual(bytes);
});

test("the tab stops at a file over the limit, before reading it when its size is known", async () => {
  const unsized = endless();
  await expect(tabFetch(async () => unsized.response)).rejects.toThrow("Too large");
  expect(unsized.seen.chunks).toBeLessThan(20);
  const sized = endless({ "content-length": String(MAX_IMAGE_BYTES + 1) });
  await expect(tabFetch(async () => sized.response)).rejects.toThrow("Too large");
  expect(sized.seen.chunks).toBeLessThan(3);
});

test("the tab gives up after the time limit", async () => {
  const hangs = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("gave up")));
    });
  await expect(tabFetch(hangs, 1)).rejects.toThrow("gave up");
});
