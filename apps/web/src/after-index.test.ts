import { expect, test } from "bun:test";

import type { Operations } from "@lydie/contract";
import type { Runtime } from "@lydie/runtime";

import { afterIndex } from "./after-index.ts";

function fake(calls: string[]): Runtime<Operations> {
  const op = (id: string) => async () => void calls.push(id);
  return {
    registry: { "doc.get": { kind: "query" }, "doc.rename": { kind: "mutation" } },
    ops: { doc: { get: op("doc.get"), rename: op("doc.rename") } },
    execute: async (id: string) => void calls.push(id),
    transaction: async (label: string) => void calls.push(label),
    history: { undo: async () => (calls.push("undo"), true) },
    // Only what the wrapper touches.
  } as unknown as Runtime<Operations>;
}

test("reads run at once, writes once the folder is indexed", async () => {
  const calls: string[] = [];
  let finish!: () => void;
  const runtime = afterIndex(fake(calls), new Promise<void>((resolve) => (finish = resolve)));

  const writes = [
    runtime.execute("doc.rename", { id: "a", title: "b" }),
    runtime.ops.doc.rename({ id: "a", title: "b" }),
    runtime.transaction("move", async () => {}),
    runtime.history.undo(),
  ];
  await runtime.execute("doc.get", { id: "a" });
  await runtime.ops.doc.get({ id: "a" });
  expect(calls).toEqual(["doc.get", "doc.get"]);

  finish();
  await Promise.all(writes);
  expect(calls.slice(2).sort()).toEqual(["doc.rename", "doc.rename", "move", "undo"]);
});

test("writes still run when indexing failed", async () => {
  const calls: string[] = [];
  const runtime = afterIndex(fake(calls), Promise.reject(new Error("unreadable")));
  await runtime.execute("doc.rename", { id: "a", title: "b" });
  expect(calls).toEqual(["doc.rename"]);
});
