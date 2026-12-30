// The view protocol: everything here crosses to an adapter, so it is plain JSON.
// Offsets are UTF-16 code units inside one block.

export type Attrs = { readonly [name: string]: unknown };

export const OBJECT = "\uFFFC";
export const LINE_BREAK = "\u2028";

export type Block = {
  key: string;
  kind: "text" | "atom";
  type: string;
  attrs: Attrs;
  // Outermost first.
  containers: readonly Container[];
  // The block is the first one inside containers[lead..]: those draw their marker on it.
  lead: number;
  // Inline objects are U+FFFC, hard breaks U+2028. An atom block's text is one U+FFFC.
  text: string;
  runs: readonly MarkRun[];
  atoms: readonly InlineAtom[];
  // "\n" in the text is part of the block, and Return inserts one.
  code: boolean;
  view?: ViewNode;
  label?: string;
  // Absent when the block has none.
  decorations?: readonly Decoration[];
};

// A range that is not part of the document. One that spans blocks arrives as one piece in each,
// with the same id. `from === to` is a caret or a label at a place. The groups there are:
// - "find", type "match": what `find` looks for, `attrs.current` true on the one it is at;
// - "presence", types "caret" and "selection": other people, `attrs` `{ clientId, name, color }`;
// - "syntax": the colours of code, the type being the token's ("keyword", "string", …);
// - "placeholder", type "placeholder", from 0 to 0 of an empty block: `attrs.text` in grey;
// - any other the host sets, such as "threads" with the type "comment".
export type Decoration = {
  id: string;
  group: string;
  type: string;
  attrs: Attrs;
  from: number;
  to: number;
};

export type Container = {
  key: string;
  type: string;
  attrs: Attrs;
  style: ContainerStyle;
};

export type ContainerStyle = {
  indent?: number;
  marker?:
    { kind: "bullet" } | { kind: "number"; value: number } | { kind: "checkbox"; checked: boolean };
  bar?: boolean;
  fill?: "neutral" | "info" | "warning" | "danger" | "success";
  title?: string;
  // Set on a container that folds: draw a marker whose tap is the event "toggle". What a closed
  // one hides is not in the view; a block of type "fold" stands for it. Go by this and not by the
  // attributes: a fold may be open in the view alone, while a find is in it or for a reader.
  fold?: "open" | "closed";
  // Side by side where there is room, stacked where there is not.
  column?: { index: number; width: number | null };
  // A table drawn as a grid (`tables: "grid"`): `columns` across, widths in points where the
  // document has them. Its rows are containers with `row`, their cells containers with `cell`.
  grid?: { columns: number; widths: readonly (number | null)[] };
  row?: number;
  // Where the cell sits: its first row and column, from 0, and how many it spans.
  cell?: {
    row: number;
    column: number;
    rowspan: number;
    colspan: number;
    header: boolean;
    align: "left" | "center" | "right" | null;
    width: number | null;
  };
};

export type MarkRun = { from: number; to: number; marks: readonly MarkValue[] };
export type MarkValue = { type: string; attrs?: Attrs };

export type InlineAtom = {
  at: number;
  type: string;
  attrs: Attrs;
  view: ViewNode;
  label: string;
};

export type ViewNode =
  | { kind: "text"; text: string; style?: "body" | "secondary" | "mono" | "title" }
  | { kind: "image"; src: string; alt?: string; aspect?: number }
  | { kind: "icon"; name: string }
  | { kind: "rule" }
  | { kind: "stack"; axis: "row" | "column"; gap?: number; children: ViewNode[] }
  | { kind: "pill"; text: string; tone?: "link" | "neutral" | "missing" }
  | { kind: "button"; label: string; event: string }
  | { kind: "component"; name: string; props: unknown; fallback: ViewNode };

export type Point = { block: string; offset: number };
// With `blocks`, whole blocks are selected, from the anchor's block to the head's: the view tints
// them and shows no caret, and sends every key and typed text as an intent while it lasts.
// With `cells`, the cells of a grid in the rectangle from the anchor's cell to the head's: the
// anchor at the start of its cell, the head at the end of its. The view tints them, shows no
// caret, and sends keys and typed text as intents while it lasts.
export type SelectionRange = { anchor: Point; head: Point; blocks?: true; cells?: true };

export type Intent = (
  | {
      type: "edit";
      from: Point;
      to: Point;
      text: string;
      // True when the native view already shows the change. False asks the engine to make it.
      applied: boolean;
      composing?: boolean;
      // The native selection after the edit, when it is not the end of the inserted text.
      selection?: SelectionRange;
    }
  | { type: "compositionEnd" }
  // With `blocks`, the whole blocks from the anchor's to the head's (a tap on a block handle).
  | { type: "select"; anchor: Point; head: Point; blocks?: boolean }
  | { type: "split" }
  | { type: "lineBreak" }
  | { type: "delete"; direction: "backward" | "forward"; unit: "character" | "word" | "line" }
  | { type: "key"; key: string }
  // `fragment` is content copied from a Plume session; `html` what another app put on the
  // pasteboard, read by the session's `parseHTML`.
  | { type: "paste"; text?: string; fragment?: unknown; html?: string }
  // With `block`, the command runs as if the selection were on that block (its start, or the
  // block itself when it is an object or a container): "turn into" from a block's menu. The
  // selection stays where it was.
  | { type: "command"; name: string; args?: unknown; block?: string }
  // On a block, a container (its marker) or, with `offset`, an inline object.
  | { type: "event"; key: string; offset?: number; name: string; payload?: unknown }
) & {
  // The revision the view showed when the person acted.
  rev?: number;
  seq?: number;
};

export type Patch =
  // Blocks removed and inserted after the block `after` (null: at the start).
  | { type: "splice"; after: string | null; remove: string[]; insert: Block[] }
  // A block that stays. Without `text` its text is unchanged, so it is safe during composition.
  // `whole` replaces whatever the view holds for the block: the engine no longer knows it.
  | { type: "update"; block: Block; text?: TextChange; whole?: true };

export type TextChange = { from: number; to: number; insert: string };

export type FormatState = {
  marks: string[];
  block: { type: string; attrs: Attrs } | null;
  containers: string[];
  can: Record<string, boolean>;
  canUndo: boolean;
  canRedo: boolean;
};

// What the engine asks of the host: something only the app can do, named by a command.
export type Request =
  // Follow a link node (`node` is its type, a wiki link's target is in `attrs`).
  | { type: "openLink"; node: string; attrs: Attrs }
  // Anything else, by name: "editLink" opens the link editor for the selection. With an `id`
  // the engine waits for the answer: the command `respond` with `{ id, value }`
  // ("createSubPage": `value` is the link to the new page as ProseMirror JSON, or null).
  | { type: "host"; name: string; payload?: unknown; id?: string };

// How a find is going: `at` is the current match, to scroll to. `current` counts from 0.
export type FindStatus = {
  query: string;
  count: number;
  current: number;
  at: SelectionRange | null;
};

export type Update = {
  rev: number;
  ack: number | null;
  // False when a key or command did nothing, so the platform may handle it.
  handled: boolean;
  // Set instead of patches when the view and the engine are out of step.
  reset: Block[] | null;
  patches: Patch[];
  selection: SelectionRange | null;
  composing: { block: string; from: number; to: number } | null;
  format: FormatState;
  // In the order the commands made them; usually none.
  requests: Request[];
  // The input rule this intent ended with (its name), or null. While it is set, a `delete
  // backward character` takes the rule back and leaves what was typed.
  ruled: string | null;
  // While a find is open.
  find?: FindStatus;
  // Ids of the decorations just set whose quote is not in the document.
  unplaced?: string[];
  // The view does not hold the last blocks yet (`Snapshot.more`).
  more?: true;
};

export type Snapshot = {
  rev: number;
  // Only the first blocks were sent, as asked: `more` gives the next ones, and any other Update
  // before that brings all of them.
  more?: true;
  blocks: Block[];
  selection: SelectionRange | null;
  format: FormatState;
};
