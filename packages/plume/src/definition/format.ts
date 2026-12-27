// The definition format, version 1: what an app's blocks are and how they are edited, as one JSON
// document. SPEC.md is the contract; these are its types. Nothing here may be a function.
import type { Fold, Roles, ToggleSpec } from "../names";

export const VERSION = 1;

// ProseMirror's schema specs without their functions, each with its name. Lists, since their order
// counts (content is filled in and marks are sorted by it) and a JSON object has none.
export type Spec = { name: string; [member: string]: unknown };
export type SchemaJSON = {
  topNode?: string;
  nodes: Spec[];
  marks?: Spec[];
};

export type Json = string | number | boolean | null | Json[] | { [name: string]: Json };

// Text made from a node.
export type TextValue =
  | string
  // An attribute as text; `or` when it is null or empty.
  | { attr: string; as?: "capitalised"; or?: TextValue }
  // The node's own text.
  | { content: true }
  | { join: TextValue[] }
  // `attr` is the parameter of the ones that read an attribute.
  | { builtin: string; attr?: string; or?: TextValue };

export type View =
  | { kind: "rule" }
  | { kind: "icon"; name: string }
  | { kind: "text"; text: TextValue; style?: "body" | "secondary" | "mono" | "title" }
  | { kind: "image"; src: TextValue; alt?: TextValue }
  | { kind: "pill"; text: TextValue; tone?: "link" | "neutral" | "missing" }
  // `props` are the node's attributes.
  | { kind: "component"; name: string; fallback: View }
  | { builtin: string };

export type Marker =
  | { kind: "bullet" }
  | { kind: "checkbox"; checked: string }
  // Counted from the parent's attribute `from`.
  | { kind: "number"; from: string };

export type Style = {
  indent?: number;
  // The first whose `in` is the parent's name, or that has none.
  marker?: (Marker & { in?: string })[];
  bar?: true;
  fill?: string | { attr: string; map: Record<string, string>; else: string };
  title?: TextValue;
  // The attribute holding the column's share.
  column?: { width: string };
  // The parts of a table drawn as a grid.
  table?: "grid" | "row" | "cell";
};

// The element a block is on the clipboard, for apps that use the same definition. A block that
// fills a role StarterKit has (a paragraph, a list) is written as HTML has it and needs none.
export type HtmlSpec = {
  tag: string;
  // `data-type`, by which it is read back.
  type: string;
  // In the order they are written. `as`: "fold" writes "open" and "closed" whatever the node's
  // words. An empty one is not written unless `always`; `or` stands for a missing one when read.
  attributes?: {
    attribute: string;
    data: string;
    as?: "json" | "number" | "fold";
    or?: Json;
    always?: true;
  }[];
  // The blocks are in a <div> of their own with this attribute ("" for none); absent, directly in it.
  content?: string;
  // What other apps show before the content, unless it is a toggle.
  caption?: { data: string; text: TextValue };
  // What other apps show of a node without content; by default its text.
  text?: TextValue;
  // The attribute that is the element's text, read back from it (or from `data-source`).
  textAttribute?: string;
};

export type Block = { html?: HtmlSpec } & (
  | { tier: "text"; placeholder?: TextValue; on?: Record<string, Step> }
  | { tier: "container"; style?: Style; fold?: Fold; on?: Record<string, Step> }
  | { tier: "atom"; view: View; label: TextValue; on?: Record<string, Step> }
);

// An attribute a command sets: a value, or one of the command's arguments. A value that is itself an
// object with `arg`, `group` or `value` in it is written `{ value }`.
export type Given =
  | Json
  | { value: Json }
  | {
      arg: string;
      // The command's argument may also be this value itself, instead of an object holding it.
      alone?: true;
      // "integer" cuts off a fraction. "fold" takes any of the node's words for open and closed.
      type?: "string" | "number" | "integer" | "fold";
      min?: number;
      max?: number;
      // Used when the argument is missing or of another type; without it the attribute is left out.
      or?: Json;
      // Without it the step does nothing. "filled": nor with an empty text.
      required?: true | "filled";
    };

// One built-in command: its name in `do`, the rest its parameters (SPEC.md lists them).
export type Step = { do: string; [param: string]: unknown };
export type Chain = Step[];

// An attribute from a rule's match.
export type Matched =
  | Json
  | { value: Json }
  | {
      // The group of the pattern; one that matched nothing or an empty text gives `or`, or null.
      group: number;
      // "fold": "+" is open and anything else closed, in the node's words.
      as?: "length" | "integer" | "lowercase" | "fold";
      // True when the group is exactly this, else false.
      is?: string;
      or?: Json;
    };

// One input rule: a pattern and what happens to what it matches.
export type Rule = { name: string; kind: string; match: string; [param: string]: unknown };

export type Key = {
  key: string;
  // "apple" or "other": bound only on such a keyboard.
  only?: "apple" | "other";
  do: Chain;
};

export type Definition = {
  plume: typeof VERSION;
  name: string;
  schema: SchemaJSON;
  roles: Roles;
  // How a new toggle is made.
  toggle?: ToggleSpec;
  blocks: Record<string, Block>;
  rules: Rule[];
  commands: Record<string, Chain>;
  keys: Key[];
  // Commands whose availability every update reports.
  track: string[];
  // Kept true after every change.
  always: string[];
  // Tried in order before the default paste.
  paste: string[];
  decorations: DecorationGroup[];
};

// A named set of marks on the page that are not in the document.
export type DecorationGroup = {
  group: string;
  // The engine makes "find" and "placeholder" itself; the host sets the others.
  by: "engine" | "host";
  // For "syntax": the block whose text is coloured, and its attribute that names the language.
  node?: string;
  language?: string;
};

export type { Fold, Roles, ToggleSpec };
