import type { Node as PMNode } from "prosemirror-model";
import type { Command } from "prosemirror-state";

import type { Container, ContainerStyle, ViewNode } from "./types";

export type EventContext = { node: PMNode; pos: number; payload: unknown };

export type Token = { from: number; to: number; type: string };

type Shared = {
  // What a tap on the block, its marker or its object does.
  on?: Record<string, (context: EventContext) => Command>;
};

export type BlockDefinition = Shared &
  (
    | {
        tier: "text";
        // What an empty one says while the caret is in it, in place of the session's `placeholder`.
        placeholder?: (node: PMNode) => string;
        // Coloured ranges of its text (offsets in `node.textContent`), for a block of code: they
        // reach the view as decorations of the group "syntax". Called once for each content.
        tokens?: (node: PMNode) => readonly Token[];
      }
    | {
        tier: "container";
        // `index` is the node's place in its parent. At the top level it is always 0:
        // keeping it there would cost a pass over the document on every edit. `outer` are the
        // containers around it, outermost first (a cell reads its row's from there).
        style?: (
          node: PMNode,
          at: { parent: PMNode; index: number; outer: readonly Container[] },
        ) => ContainerStyle;
        // Content the view does not hold. After the children `shownWhenFolded` leaves (none
        // by default; a toggle's line) comes one block of type "fold" standing for the rest.
        // Its tap is the event "unfold", handled by this container's `on.unfold`.
        folded?: (node: PMNode) => boolean;
        shownWhenFolded?: (node: PMNode) => number;
        // Whether an open one can be folded: the view then draws a marker (`ContainerStyle.fold`).
        foldable?: (node: PMNode) => boolean;
      }
    | {
        // A node with content (a table) is one object to the view: its content is not text.
        tier: "atom";
        view?: (node: PMNode) => ViewNode;
        label?: (node: PMNode) => string;
      }
  );

export type Definitions = {
  // By node name. A node without one is text when it is a textblock, an object when it is a
  // leaf or an atom, and a container otherwise.
  blocks: Record<string, BlockDefinition>;
  // The inline node drawn as a line break inside a block.
  lineBreak: string;
  // The block whose text `highlightCode` colours, and its attribute that names the language.
  syntax?: { node: string; language?: string };
};

export type Tier = "text" | "container" | "atom";

export function tierOf(node: PMNode, definitions: Definitions): Tier {
  const defined = definitions.blocks[node.type.name];
  if (defined) return defined.tier;
  if (node.isTextblock) return "text";
  if (node.isLeaf || node.isAtom) return "atom";
  return "container";
}

// What `table` has by a name a host or a page gives, and not what every object has ("constructor").
export const own = <T>(
  table: Readonly<Record<string, T>> | undefined,
  name: string,
): T | undefined => (table && Object.hasOwn(table, name) ? table[name] : undefined);
