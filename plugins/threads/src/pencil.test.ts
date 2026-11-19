import { describe, expect, test } from "bun:test";

import type { Thread } from "@lydie/plugin-api";
import { EditorState, getLydieSchema } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { applyThreads, threadsKey, threadsState } from "./extension.ts";
import type { Marked, ThreadsMeta } from "./extension.ts";
import { commentsOf, eraseRanges, passages, pencilOf, writersOf } from "./pencil.ts";
import { docText, rangeOf } from "./text.ts";

const schema = getLydieSchema();
const p = (text: string) => schema.nodes.paragraph!.create(null, text ? schema.text(text) : null);
const page = (...blocks: ProseMirrorNode[]) => schema.nodes.doc!.create(null, blocks);

function thread(patch: Partial<Thread>): Thread {
  return {
    id: "t",
    workspaceId: "ws",
    documentId: "d",
    kind: "comment",
    anchor: { quote: "x", prefix: "", suffix: "" },
    body: "",
    replies: [],
    resolvedAt: null,
    resolvedBy: null,
    sessionId: null,
    createdAt: "2026-11-19T10:00:00.000Z",
    updatedAt: "2026-11-19T10:00:00.000Z",
    deletedAt: null,
    createdBy: "u1",
    updatedBy: "u1",
    ...patch,
  };
}

// The text left after erasing the passages quoted.
function erased(doc: ProseMirrorNode, ...quotes: string[]): string[] {
  const text = docText(doc);
  const ranges = quotes.map((quote) => rangeOf(text, { quote, prefix: "", suffix: "" })!);
  const state = EditorState.create({ doc });
  const tr = state.tr;
  for (const range of eraseRanges(doc, ranges)) tr.delete(range.from, range.to);
  const out: string[] = [];
  tr.doc.forEach((block) => out.push(block.textContent));
  return out;
}

describe("which threads are pencil", () => {
  const comment = thread({ id: "c" });
  const edit = thread({ id: "e", kind: "edit", createdBy: "agent:claude:a1:u1" });
  const kept = thread({ id: "k", kind: "edit", resolvedAt: "2026-11-19T11:00:00.000Z" });

  test("the margin and the count get comments only; pencil is the open edits", () => {
    expect(commentsOf([comment, edit, kept]).map((t) => t.id)).toEqual(["c"]);
    expect(pencilOf([comment, edit, kept]).map((t) => t.id)).toEqual(["e"]);
  });

  test("the bar names who wrote it", () => {
    expect(writersOf([edit]).name).toBe("Claude");
    expect(writersOf([edit, thread({ kind: "edit", createdBy: "agent:codex:a2:u1" })]).name).toBe(
      "Claude and Codex",
    );
    expect(passages(1)).toBe("1 passage");
    expect(passages(3)).toBe("3 passages");
  });

  test("an edit is drawn in pencil, a comment highlighted", () => {
    let state = EditorState.create({ doc: page(p("The plan. It covers sync. Done.")) });
    const marked: Marked[] = [
      { id: "e", kind: "edit", anchor: { quote: "It covers sync.", prefix: "", suffix: "" } },
      { id: "c", kind: "comment", anchor: { quote: "Done", prefix: "", suffix: "" } },
    ];
    const tr = state.tr.setMeta(threadsKey, { threads: marked } satisfies ThreadsMeta);
    state = state.apply(tr);
    const threads = applyThreads(tr, threadsState(state), state.doc);
    const specs = threads.decorations
      .find()
      .map((d) => (d as unknown as { type: { attrs: Record<string, string> } }).type.attrs);
    expect(specs.find((a) => a["data-pencil"] === "e")).toBeDefined();
    expect(specs.find((a) => a["data-pencil"] === "e")!["data-thread"]).toBeUndefined();
    expect(specs.find((a) => a["data-thread"] === "c")!["data-thread-kind"]).toBe("comment");
  });
});

describe("erasing", () => {
  test("a sentence inside a paragraph, with one space next to it", () => {
    expect(erased(page(p("The plan. It covers sync. Done.")), "It covers sync.")).toEqual([
      "The plan. Done.",
    ]);
    expect(erased(page(p("The plan. It covers sync.")), "It covers sync.")).toEqual(["The plan."]);
    expect(erased(page(p("It covers sync. The plan.")), "It covers sync.")).toEqual(["The plan."]);
  });

  test("a whole paragraph, without leaving an empty one", () => {
    expect(erased(page(p("One."), p("Added."), p("Two.")), "Added.")).toEqual(["One.", "Two."]);
  });

  test("a whole list item, and the list when it held only that", () => {
    const item = (text: string) => schema.nodes.listItem!.create(null, p(text));
    const list = (...items: ProseMirrorNode[]) => schema.nodes.bulletList!.create(null, items);
    expect(erased(page(p("Intro."), list(item("a"), item("Added item"))), "Added item")).toEqual([
      "Intro.",
      "a",
    ]);
    expect(erased(page(p("Intro."), list(item("Added item"))), "Added item")).toEqual(["Intro."]);
  });

  test("never the page's only block", () => {
    expect(erased(page(p("Added.")), "Added.")).toEqual([""]);
  });

  test("several passages in one go", () => {
    expect(
      erased(page(p("The plan. It covers sync. Done."), p("Added.")), "It covers sync.", "Added."),
    ).toEqual(["The plan. Done."]);
  });
});
