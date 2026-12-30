import type { Preset } from "@lydie/plume";
import type { Node as PMNode, Schema } from "prosemirror-model";

// What the suites run on. `docs` has at least "lists" and "tables"; `edited` names the ones random
// edits are made in.
export type Setup = {
  schema: Schema;
  // Tables as objects, and as a grid.
  preset: Preset;
  grid: Preset;
  parse: (text: string) => { doc: PMNode };
  docs: Record<string, PMNode>;
  edited: string[];
};
