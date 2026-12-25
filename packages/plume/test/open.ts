import { expect } from "bun:test";

import { parse, schema } from "@lydie/markdown";

import { lydiePreset, Session, TextModel } from "../src/index";
import type { Block, DecorationSpec, Definitions, Point, Preset } from "../src/index";
import { ReferenceView } from "./view";

export const preset = lydiePreset(schema, { mac: true });

const definitionsOf = new WeakMap<Session, Definitions>();

export function open(markdown: string, using: Preset = preset) {
  const session = new Session({ ...using, schema, doc: parse(markdown).doc, mac: true });
  definitionsOf.set(session, using.definitions);
  const view = new ReferenceView(session);
  const at = (block: number, offset: number): Point => ({ block: view.blocks[block]!.key, offset });
  const caret = (block: number, offset: number) =>
    view.send({ type: "select", anchor: at(block, offset), head: at(block, offset) });
  return { session, view, at, caret };
}

const unkeyed = (blocks: readonly Block[]) =>
  blocks.map((block) => ({
    ...block,
    key: "",
    containers: block.containers.map((container) => ({ ...container, key: "" })),
  }));

// The view holds what the engine holds, and the engine's incremental model is what a fresh
// one would be.
// `definitions` for a session `open` did not make; by default Lydie's.
export function expectInStep(session: Session, view: ReferenceView, definitions?: Definitions) {
  session.state.doc.check();
  expect(view.blocks).toEqual([...session.blocks]);
  definitions ??= definitionsOf.get(session) ?? preset.definitions;
  const fresh = new TextModel(session.state.doc, definitions);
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
