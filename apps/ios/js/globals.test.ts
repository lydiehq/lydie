// The globals as a phone has them: in a context with nothing but the language and the host.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

import type { Answers } from "./host.ts";

const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "globals.ts")],
  format: "iife",
  target: "browser",
});
const script = await built.outputs[0]!.text();

type Listening = AbortSignal & { listeners: Map<string, Map<unknown, boolean>> };

function phone() {
  const cancelled: number[] = [];
  let asked = 0;
  const host = {
    log() {},
    fetch: (id: number) => (asked = id),
    cancelFetch: (id: number) => cancelled.push(id),
  };
  const context = createContext({ __host: host, __folders: {} });
  runInContext(script, context);
  const { fetch, AbortController, __answers } = context as {
    fetch: typeof globalThis.fetch;
    AbortController: new () => { signal: Listening; abort(): void };
    __answers: Answers;
  };
  const waiting = (signal: Listening) => signal.listeners.get("abort")?.size ?? 0;
  return { fetch, AbortController, answers: __answers, cancelled, asked: () => asked, waiting };
}

test("a request that has ended leaves nothing on a signal that lives on", async () => {
  const { fetch, AbortController, answers, asked, cancelled, waiting } = phone();
  const { signal, abort } = new AbortController();
  for (const end of [answers.end, (id: number) => answers.fail(id, "offline")]) {
    const response = fetch("https://lydie.co", { signal });
    expect(waiting(signal)).toBe(1);
    answers.response(asked(), 200, "", []);
    end(asked());
    await response;
    expect(waiting(signal)).toBe(0);
  }
  void abort;
  expect(cancelled).toEqual([]);
});

test("a body that is cancelled is let go of, and what still comes for it is dropped", async () => {
  const { fetch, AbortController, answers, asked, cancelled, waiting } = phone();
  const { signal } = new AbortController();
  const response = fetch("https://lydie.co", { signal });
  answers.response(asked(), 200, "", []);
  const reader = (await response).body!.getReader();
  await reader.cancel();
  expect(cancelled).toEqual([asked()]);
  expect(waiting(signal)).toBe(0);
  answers.chunk(asked(), new ArrayBuffer(4));
  expect((await reader.read()).done).toBe(true);
  await reader.cancel();
  expect(cancelled).toHaveLength(1);
});

test("aborting ends the request and its body", async () => {
  const { fetch, AbortController, answers, asked, cancelled } = phone();
  const controller = new AbortController();
  const response = fetch("https://lydie.co", { signal: controller.signal });
  answers.response(asked(), 200, "", []);
  const read = (await response).body!.getReader().read();
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelled).toEqual([asked()]);
});
