import { expect } from "bun:test";

import type { Node as PMNode, Schema } from "prosemirror-model";

import { Session, standardPreset, TextModel } from "../src/index";
import type { Block, DecorationSpec, Point, Preset } from "../src/index";
import { parse } from "./markdown";
import { testSchema } from "./schema";
import { ReferenceView } from "./view";

// `open` for tests on one schema and preset: a session on a document written as text, with the
// reference view on it.
export function opener(schema: Schema, preset: Preset, read: (text: string) => { doc: PMNode }) {
  return (text: string, using: Preset = preset) => {
    const session = new Session({ ...using, schema, doc: read(text).doc, mac: true });
    const view = new ReferenceView(session);
    const at = (block: number, offset: number): Point => ({
      block: view.blocks[block]!.key,
      offset,
    });
    const caret = (block: number, offset: number) =>
      view.send({ type: "select", anchor: at(block, offset), head: at(block, offset) });
    return { session, view, at, caret };
  };
}

export const preset = standardPreset(testSchema, { mac: true });
export const open = opener(testSchema, preset, parse);

const unkeyed = (blocks: readonly Block[]) =>
  blocks.map((block) => ({
    ...block,
    key: "",
    containers: block.containers.map((container) => ({ ...container, key: "" })),
  }));

// The view holds what the engine holds, and the engine's incremental model is what a fresh
// one would be.
export function expectInStep(session: Session, view: ReferenceView) {
  session.state.doc.check();
  expect(view.blocks).toEqual([...session.blocks]);
  const fresh = new TextModel(session.state.doc, session.definitions);
  // A container made closed is open in the view for the caret in it: the view's state alone.
  const { head } = session.state.selection;
  const at = view.selection?.head.block;
  if (fresh.hiding(head) && at && view.block(at).type !== "fold") fresh.reveal(head, "caret");
  for (const [group, specs] of session.decorations) fresh.decorate(group, specs);
  expect(unkeyed(session.blocks)).toEqual(unkeyed(fresh.blocks));
}

// Every occurrence of `word`, as a find-in-page would mark it.
export function find(session: Session, word: string): DecorationSpec[] {
  const found: DecorationSpec[] = [];
  session.state.doc.descendants((node, pos) => {
    const text = node.text ?? "";
    for (let at = text.indexOf(word); word && at >= 0; at = text.indexOf(word, at + 1)) {
      found.push({
        id: `m${found.length}`,
        type: "match",
        from: pos + at,
        to: pos + at + word.length,
      });
    }
  });
  return found;
}
