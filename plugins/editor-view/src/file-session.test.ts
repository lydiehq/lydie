// What a folder window sends main while typing: the blocks that changed since the last update.
import { describe, expect, test } from "bun:test";

import type { DocumentSession } from "@lydie/plugin-api";
import { getLydieSchema } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";

import { OpenFile, patchFrom } from "./file-session.tsx";

const schema = getLydieSchema();
const para = (text: string) => schema.node("paragraph", null, [schema.text(text)]);
const docOf = (...blocks: ReturnType<typeof para>[]) => schema.node("doc", null, blocks);

describe("document patches", () => {
  const sent = docOf(para("one"), para("two"), para("three"));

  test("send only the blocks that are not the nodes main has", () => {
    // An edit replaces its block's node; the others stay the same objects.
    const edited = sent.copy(sent.content.replaceChild(1, para("two, edited")));
    expect(patchFrom({ seq: 4, doc: sent }, edited)).toEqual({
      type: "patch",
      base: 4,
      from: 1,
      to: 2,
      content: [para("two, edited").toJSON()],
      count: 3,
    });
  });

  test("cover insertions, deletions and no change", () => {
    const inserted = docOf(sent.child(0), para("new"), sent.child(1), sent.child(2));
    expect(patchFrom({ seq: 1, doc: sent }, inserted)).toMatchObject({
      from: 1,
      to: 1,
      content: [para("new").toJSON()],
      count: 4,
    });
    const deleted = docOf(sent.child(0), sent.child(2));
    expect(patchFrom({ seq: 1, doc: sent }, deleted)).toMatchObject({
      from: 1,
      to: 2,
      content: [],
      count: 2,
    });
    expect(patchFrom({ seq: 1, doc: sent }, sent)).toMatchObject({ from: 3, to: 3, content: [] });
  });

  test("a document rebuilt from scratch is sent whole", () => {
    const rebuilt = docOf(para("one"), para("two"), para("three"));
    expect(patchFrom({ seq: 1, doc: sent }, rebuilt)).toMatchObject({ from: 0, to: 3, count: 3 });
  });
});

describe("an open file", () => {
  function setup(answers: { stale?: boolean }[] = []) {
    const calls: string[] = [];
    const pending: (() => void)[] = [];
    let arrived = () => {};
    let seq = 0;
    const session: DocumentSession = {
      source: "",
      update: () => ++seq,
      save: () => {
        calls.push("save");
        const answer = answers.shift() ?? {};
        const s = ++seq;
        return new Promise((resolve) => {
          pending.push(() => resolve({ changed: true, seq: s, ...answer }));
          arrived();
        });
      },
      subscribe: () => () => {},
      close: () => calls.push("close"),
    };
    const doc = docOf(para("one"));
    const editor = { isDestroyed: false, state: { doc } } as unknown as Editor;
    const open = new OpenFile(
      session,
      () => editor,
      () => true,
      () => {},
      1,
    );
    const answer = async () => {
      if (!pending.length) await new Promise<void>((resolve) => (arrived = resolve));
      pending.shift()!();
    };
    return { open, calls, answer };
  }

  test("closing waits for a save started in the same tick", async () => {
    const { open, calls, answer } = setup();
    const closed = open.close();
    const saved = open.save();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(["save"]);
    await answer();
    await saved;
    await closed;
    expect(calls).toEqual(["save", "close"]);
  });

  test("a save after the close is refused", async () => {
    const { open } = setup();
    await open.close();
    await expect(open.save()).rejects.toThrow();
  });

  test("a save that stays stale fails instead of ending quietly", async () => {
    const { open, answer } = setup([
      { stale: true },
      { stale: true },
      { stale: true },
      { stale: true },
    ]);
    // Not `expect(...).rejects` held across the answers: Bun 1.4.4 hangs on that.
    const failed = open.save().then(
      () => null,
      (error: unknown) => error,
    );
    for (let i = 0; i < 4; i++) await answer();
    expect(await failed).toBeInstanceOf(Error);
    expect(String(await failed)).toContain("kept changing");
  });
});
