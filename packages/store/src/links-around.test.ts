import { afterEach, expect, test } from "bun:test";

import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

test("the links from and to some documents, once each, without those of trashed pages", async () => {
  const { runtime, store } = await openTestStore();
  const make = (title: string, markdown: string) =>
    runtime.ops.doc.create({ workspaceId: "ws", title, markdown });
  const a = await make("A", "a");
  const b = await make("B", "To [[A]] and [[Nowhere]].");
  const c = await make("C", "To [[A]] and [[Other]].");
  const gone = await make("Gone", "To [[A]].");
  await make("Other", "To [[C]].");
  await runtime.ops.doc.delete({ id: gone.id });

  const around = async (...ids: string[]) =>
    (await store.linksAround(ids)).map((l) => [l.sourceId, l.targetRef, l.targetId]).sort();
  const fromB = [
    [b.id, "A", a.id],
    [b.id, "Nowhere", null],
  ];
  expect(await around(a.id, b.id)).toEqual([...fromB, [c.id, "A", a.id]].sort());
  expect(await around(b.id)).toEqual(fromB);
  expect(await around()).toEqual([]);
});
