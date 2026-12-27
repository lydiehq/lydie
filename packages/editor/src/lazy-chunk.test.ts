import { describe, expect, test } from "bun:test";

import { lazyChunk } from "./lazy-chunk";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("lazyChunk", () => {
  test("loads once while a load is under way", async () => {
    let calls = 0;
    const gate = deferred<string>();
    const chunk = lazyChunk(() => {
      calls++;
      return gate.promise;
    });
    const a = chunk.load();
    const b = chunk.load();
    expect(chunk.get().status).toBe("loading");
    gate.resolve("x");
    expect(await a).toBe("x");
    expect(await b).toBe("x");
    expect(await chunk.load()).toBe("x");
    expect(calls).toBe(1);
    expect(chunk.value()).toBe("x");
  });

  test("a failed load is a state, and the next load tries again", async () => {
    const attempts = [deferred<string>(), deferred<string>()];
    let calls = 0;
    const chunk = lazyChunk(() => attempts[calls++]!.promise);
    const seen: string[] = [];
    chunk.subscribe(() => seen.push(chunk.get().status));

    const first = chunk.load();
    attempts[0]!.reject(new Error("offline"));
    await expect(first).rejects.toThrow("offline");
    expect(chunk.get()).toMatchObject({ status: "failed" });
    expect(chunk.value()).toBeNull();

    const second = chunk.load();
    attempts[1]!.resolve("y");
    expect(await second).toBe("y");
    expect(chunk.get()).toEqual({ status: "ready", value: "y" });
    expect(seen).toEqual(["loading", "failed", "loading", "ready"]);
  });

  test("a loader that throws synchronously fails the load", async () => {
    const chunk = lazyChunk<string>(() => {
      throw new Error("boom");
    });
    await expect(chunk.load()).rejects.toThrow("boom");
    expect(chunk.get().status).toBe("failed");
  });
});
