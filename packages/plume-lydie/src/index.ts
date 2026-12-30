import { loadDefinition } from "@lydie/plume";
import type { LoadOptions, Preset, SelectedBlocks } from "@lydie/plume";
import * as parts from "@lydie/plume/commands";
import type { Reference, TurnIntoType } from "@lydie/plume/commands";
import { htmlClipboard } from "@lydie/plume/html";
import type { Node as PMNode, ResolvedPos, Schema, Slice } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

import { lydieBehaviour } from "./definition";
import type { FoldForm, LydieDefinitionOptions } from "./definition";

export { lydieDefinition, MAX_COLUMNS, TOGGLE_KIND } from "./definition";
export type { FoldForm, LydieDefinitionOptions } from "./definition";

export type LydiePresetOptions = LydieDefinitionOptions & {
  // Whether keys are an Apple keyboard's: some shortcuts are bound only off one.
  mac?: boolean;
  // A host's own selection of whole blocks besides Plume's (the web's selected table), so
  // Mod-d, Mod-Shift-Arrow and Tab act on its blocks and keep it.
  blocks?: SelectedBlocks;
  trace?: LoadOptions["trace"];
};

// Lydie's definition on a schema that is already there; what the schema lacks is left out.
export function lydiePreset(schema: Schema, options: LydiePresetOptions = {}): Preset {
  const { mac, blocks, trace, ...rest } = options;
  return loadDefinition(lydieBehaviour(rest), { schema, mac, blocks, trace }).preset;
}

const formOf = (schema: Schema): FoldForm =>
  // The web editor's schema, whose images are blocks, keeps a fold as "open" and "closed".
  schema.nodes.image?.isInline === false ? "editor" : "markdown";

// Lydie's blocks as HTML on the clipboard, as the web editor writes them.
export const lydieClipboard = (schema: Schema) =>
  htmlClipboard(schema, lydieBehaviour({ fold: formOf(schema) }));

// For a host that runs the preset in its own editor and draws these blocks itself.
const NAMES: Record<FoldForm, parts.Names> = {
  markdown: parts.namesIn(lydieBehaviour()),
  editor: parts.namesIn(lydieBehaviour({ fold: "editor" })),
};
const names = NAMES.markdown;
type Range = { from: number; to: number };

export const isToggle = (node: PMNode | null | undefined) => names.isToggle(node);
export const canTurnInto = (node: PMNode) => parts.canTurnInto(names, node);
export const turnIntoTypeOf = (node: PMNode, parent?: PMNode) =>
  parts.turnIntoTypeOf(names, node, parent);
export const turnIntoTargets = (state: EditorState) => parts.turnIntoTargets(names, state);
export const canTurnRangeInto = (doc: PMNode, range: Range, type: TurnIntoType) =>
  parts.canTurnRangeInto(names, doc, range, type);
// A new toggle's fold is written in `form`.
export const turnInto = (tr: Transaction, range: Range, type: TurnIntoType, form?: FoldForm) =>
  parts.turnInto(NAMES[form ?? "markdown"], tr, range, type);
export const closedEnds = (doc: PMNode, pos: number) => parts.closedEnds(names, doc, pos);
export const headingAsLine = (slice: Slice, $from: ResolvedPos, $to?: ResolvedPos) =>
  parts.headingAsLine(names, slice, $from, $to);

export {
  isImageTarget,
  parseReference as parseWikiLink,
  referenceLabel as wikiLinkLabel,
  referenceSource as wikiLinkSource,
  TURN_INTO_TYPES,
} from "@lydie/plume/commands";
export type { TurnIntoType } from "@lydie/plume/commands";
export type WikiLinkAttrs = Reference;
