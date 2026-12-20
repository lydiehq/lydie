import { expect, test } from "bun:test";

import { createHost } from "./host";
import type { Snapshot, Update } from "./types";

test("a host drives a session with nothing but JSON strings", () => {
  const host = createHost();
  const doc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
  };
  const opened = JSON.parse(host.open(JSON.stringify({ doc }))) as Snapshot & { id: number };
  const block = opened.blocks[0]!.key;
  const point = { block, offset: 1 };
  host.dispatch(
    opened.id,
    JSON.stringify({ type: "select", anchor: point, head: point, rev: opened.rev }),
  );
  const escaped = JSON.parse(
    host.dispatch(opened.id, JSON.stringify({ type: "key", key: "Escape" })),
  );
  expect(escaped.selection).toEqual({
    anchor: point && { block, offset: 0 },
    head: point,
    blocks: true,
  });
  host.dispatch(opened.id, JSON.stringify({ type: "select", anchor: point, head: point }));
  const split = JSON.parse(
    host.dispatch(opened.id, JSON.stringify({ type: "split", rev: opened.rev })),
  ) as Update;
  expect(split.patches.map((patch) => patch.type)).toEqual(["splice"]);
  const remote = JSON.parse(host.remote(opened.id, "!")) as Update;
  expect(remote.patches[0]).toMatchObject({
    type: "update",
    text: { from: 0, to: 0, insert: "!" },
  });
  expect(JSON.parse(host.document(opened.id))).toEqual({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "x" }] },
      { type: "paragraph", content: [{ type: "text", text: "!" }] },
    ],
  });
});

test("a host copies the selection or a range as text, ProseMirror JSON and HTML", () => {
  const host = createHost();
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Hi ", marks: [{ type: "bold" }] }] },
      { type: "paragraph", content: [{ type: "text", text: "there" }] },
    ],
  };
  const opened = JSON.parse(host.open(JSON.stringify({ doc }))) as Snapshot & { id: number };
  const [first, second] = opened.blocks.map((block) => block.key);
  const range = { anchor: { block: first!, offset: 0 }, head: { block: second!, offset: 3 } };
  const copied = JSON.parse(host.copy(opened.id, JSON.stringify(range))) as Record<string, unknown>;
  expect(copied.text).toBe("Hi \nthe");
  expect(copied.html).toBe("<p><strong>Hi </strong></p><p>the</p>");
  expect((copied.fragment as { content: unknown[] }).content).toHaveLength(2);
  host.dispatch(opened.id, JSON.stringify({ type: "select", ...range, rev: opened.rev }));
  expect(host.copy(opened.id)).toBe(host.copy(opened.id, JSON.stringify(range)));
});
