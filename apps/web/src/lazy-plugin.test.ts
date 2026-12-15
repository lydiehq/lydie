import { afterEach, expect, spyOn, test } from "bun:test";

import type { PluginContext, PluginDef } from "@lydie/plugin-api";

import { lazyPlugin } from "./lazy-plugin.ts";

let warn: { mockRestore(): void } | null = null;
afterEach(() => {
  warn?.mockRestore();
  warn = null;
});

function context() {
  const failures: unknown[] = [];
  const ctx = { fail: (error: unknown) => void failures.push(error) } as unknown as PluginContext;
  return { ctx, failures };
}

async function until(done: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test("a load that fails is the plugin's failure", async () => {
  const { ctx, failures } = context();
  const plugin = lazyPlugin({ id: "late", name: "Late" }, () =>
    Promise.reject(new Error("Chunk missing")),
  );
  plugin.activate(ctx);
  await until(() => failures.length > 0);
  expect(failures).toEqual([new Error("Chunk missing")]);
});

test("an activate that throws once loaded is the plugin's failure", async () => {
  const { ctx, failures } = context();
  const loaded: PluginDef = {
    id: "late",
    name: "Late",
    activate() {
      throw new Error("Bad start");
    },
  };
  const plugin = lazyPlugin({ id: "late", name: "Late" }, async () => loaded);
  plugin.activate(ctx);
  await until(() => failures.length > 0);
  expect(failures).toEqual([new Error("Bad start")]);
});

test("permissions that differ from the entry's are pointed out", async () => {
  const spy = spyOn(console, "warn").mockImplementation(() => {});
  warn = spy;
  const { ctx } = context();
  const loaded: PluginDef = { id: "late", name: "Late", permissions: ["account"], activate() {} };
  const plugin = lazyPlugin({ id: "late", name: "Late" }, async () => loaded);
  expect(plugin.permissions).toBeUndefined();
  plugin.activate(ctx);
  await until(() => spy.mock.calls.length > 0);
  expect(spy.mock.calls[0]?.[0]).toContain("declares permissions [account]");
});

test("a load that failed is tried again at the next activation", async () => {
  let attempts = 0;
  const activated: string[] = [];
  const plugin = lazyPlugin({ id: "late", name: "Late" }, async () => {
    attempts++;
    if (attempts <= 2) throw new Error("Chunk missing");
    return { id: "late", name: "Late", activate: () => void activated.push("late") };
  });
  // The idle preload is the first attempt.
  await until(() => attempts === 1);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const first = context();
  plugin.activate(first.ctx);
  await until(() => first.failures.length > 0);
  const second = context();
  plugin.activate(second.ctx);
  await until(() => activated.length > 0);
  expect(attempts).toBe(3);
  expect(second.failures).toEqual([]);
});

test("a failure after deactivation is not reported", async () => {
  let fail = (_: Error) => {};
  const { ctx, failures } = context();
  const plugin = lazyPlugin(
    { id: "late", name: "Late" },
    () => new Promise<PluginDef>((_, reject) => (fail = reject)),
  );
  const stop = plugin.activate(ctx);
  if (typeof stop === "function") stop();
  fail(new Error("Chunk missing"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(failures).toEqual([]);
});
