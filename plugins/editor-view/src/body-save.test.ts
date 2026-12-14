import { describe, expect, test } from "bun:test";

import { BodySaver, transition } from "./body-save.ts";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function saverWith() {
  const writes: ReturnType<typeof deferred>[] = [];
  const errors: unknown[] = [];
  let nothing = false;
  const saver = new BodySaver(
    () => {
      if (nothing) return null;
      const d = deferred();
      writes.push(d);
      return d.promise;
    },
    (error) => errors.push(error),
  );
  return {
    saver,
    writes,
    errors,
    nothingToWrite: () => {
      nothing = true;
    },
  };
}

describe("saving the body", () => {
  test("stays unsaved until the write succeeds", async () => {
    const { saver, writes } = saverWith();
    saver.edit();
    const flushed = saver.flush();
    expect(saver.state.kind).toBe("saving");
    expect(saver.unsaved).toBe(true);
    writes[0]!.resolve();
    await flushed;
    expect(saver.state.kind).toBe("clean");
  });

  test("a failed write stays unsaved and the next flush writes again", async () => {
    const { saver, writes, errors } = saverWith();
    saver.edit();
    const first = saver.flush();
    writes[0]!.reject(new Error("offline"));
    await first;
    expect(saver.state).toMatchObject({ kind: "failed" });
    expect(saver.unsaved).toBe(true);
    expect(errors).toHaveLength(1);
    const retry = saver.flush();
    expect(writes).toHaveLength(2);
    writes[1]!.resolve();
    await retry;
    expect(saver.state.kind).toBe("clean");
  });

  test("edits made during a write are saved once it finishes", async () => {
    const { saver, writes } = saverWith();
    saver.edit();
    const first = saver.flush();
    saver.edit();
    void saver.flush();
    expect(writes).toHaveLength(1);
    writes[0]!.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(writes).toHaveLength(2);
    expect(saver.state.kind).toBe("saving");
    writes[1]!.resolve();
    await first;
    expect(saver.state.kind).toBe("clean");
  });

  test("nothing to write is clean", async () => {
    const { saver, nothingToWrite } = saverWith();
    saver.edit();
    nothingToWrite();
    await saver.flush();
    expect(saver.state.kind).toBe("clean");
  });

  test("a write that throws before its promise is a failure", async () => {
    const errors: unknown[] = [];
    const saver = new BodySaver(
      () => {
        throw new Error("boom");
      },
      (error) => errors.push(error),
    );
    saver.edit();
    await saver.flush();
    expect(saver.state.kind).toBe("failed");
    expect(errors).toHaveLength(1);
  });

  test("transitions refuse events that do not apply", () => {
    expect(transition({ kind: "clean" }, { type: "start" })).toEqual({ kind: "clean" });
    expect(transition({ kind: "clean" }, { type: "done" })).toEqual({ kind: "clean" });
    expect(transition({ kind: "dirty" }, { type: "fail", error: 1 })).toEqual({ kind: "dirty" });
  });
});
