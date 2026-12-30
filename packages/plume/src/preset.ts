import type { Schema } from "prosemirror-model";

import type { BlockDefinition, Token } from "./define";
import { loadDefinition } from "./definition/load";
import type { Preset } from "./session";
import { standardBehaviour } from "./standard";
import type { Tables } from "./standard";

export type PresetOptions = {
  // Whether keys are an Apple keyboard's: some shortcuts are bound only off one.
  mac?: boolean;
  // How tables reach the view: one object whose cells change through the event `editCell`
  // (the default), or a grid of cell containers whose paragraphs are blocks like any other,
  // for adapters that draw one.
  tables?: Tables;
};

// The standard definition on an app's own schema. What the schema lacks is left out.
export const standardPreset = (schema: Schema, options: PresetOptions = {}): Preset =>
  loadDefinition(standardBehaviour(options.tables), { schema, mac: options.mac }).preset;

// The preset with its code blocks coloured: `highlight` gives the tokens of a text in a language
// (null when the block names none). An app brings its own grammars.
export function highlightCode(
  preset: Preset,
  highlight: (text: string, language: string | null) => readonly Token[],
): Preset {
  const { definitions } = preset;
  const { node: name = "codeBlock", language = "language" } = definitions.syntax ?? {};
  const own = definitions.blocks[name];
  const block: BlockDefinition = {
    ...(own?.tier === "text" ? own : {}),
    tier: "text",
    tokens: (node) => highlight(node.textContent, (node.attrs[language] as string | null) ?? null),
  };
  return {
    ...preset,
    definitions: { ...definitions, blocks: { ...definitions.blocks, [name]: block } },
  };
}
