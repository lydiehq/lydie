import { expect } from "bun:test";

import { parse, schema } from "@lydie/markdown";

import { Session, TextModel } from "../src/index";
import type { Block, Point } from "../src/index";
import { lydiePreset } from "./lydie";
import { ReferenceView } from "./view";

export const preset = lydiePreset();

export function open(markdown: string) {
  const session = new Session({ ...preset, schema, doc: parse(markdown).doc, mac: true });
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
export function expectInStep(session: Session, view: ReferenceView) {
  session.state.doc.check();
  expect(view.blocks).toEqual([...session.blocks]);
  const fresh = new TextModel(session.state.doc, preset.definitions);
  expect(unkeyed(session.blocks)).toEqual(unkeyed(fresh.blocks));
}
