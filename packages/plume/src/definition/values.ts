// The values a definition writes as data: attributes from a command's arguments or a rule's match,
// and text made from a node.
import type { Node as PMNode } from "prosemirror-model";

import { imageText, isImageTarget } from "../commands/images";
import { parseReference, referenceLabel, referenceSource } from "../commands/references";
import type { Reference } from "../commands/references";
import type { Names } from "../names";
import type { Given, Json, Matched, TextValue } from "./format";

export type Attributes = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MISSING = Symbol("missing");

// Whether a word stands for an open fold (true) or a closed one (false) in any of the pairs.
function openWord(names: Names, node: string | undefined, value: unknown): boolean | null {
  for (const pair of names.folds[node ?? ""]?.values ?? []) {
    if (value === pair[0]) return true;
    if (value === pair[1]) return false;
  }
  return null;
}

type FromArgs = Extract<Given, { arg: string }>;

function typed(given: FromArgs, value: unknown, names: Names, node?: string): unknown {
  switch (given.type) {
    case undefined:
      return value === undefined ? MISSING : value;
    case "string":
      return typeof value === "string" ? value : MISSING;
    case "fold": {
      if (value === null) return null;
      const open = openWord(names, node, value);
      return open === null ? MISSING : names.foldValue(node!, open);
    }
    case "number":
    case "integer": {
      let number = typeof value === "number" ? value : NaN;
      if (typeof value === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(value)) number = Number(value);
      if (!Number.isFinite(number)) return MISSING;
      if (given.type === "integer") number = Math.trunc(number);
      return Math.min(given.max ?? Infinity, Math.max(given.min ?? -Infinity, number));
    }
  }
}

// `node`: the node the value is an attribute of. Undefined when it is left out, null in `found`
// when a required one is missing.
export function readGiven(
  given: Given,
  args: unknown,
  names: Names,
  node?: string,
): { found: unknown } | null {
  if (!isObject(given)) return { found: given };
  if (!("arg" in given)) return { found: "value" in given ? given.value : given };
  const from = given as FromArgs;
  const held = isObject(args) ? args[from.arg] : from.alone ? args : undefined;
  let found = typed(from, held, names, node);
  if (found === MISSING) {
    if (from.required) return null;
    found = from.or;
  }
  return from.required === "filled" && found === "" ? null : { found };
}

export function readMatched(
  matched: Matched,
  match: RegExpExecArray,
  names: Names,
  node?: string,
): unknown {
  if (!isObject(matched)) return matched;
  if (!("group" in matched)) return "value" in matched ? matched.value : matched;
  const { group, as, is, or } = matched as Extract<Matched, { group: number }>;
  const text = match[group];
  if (is !== undefined) return text === is;
  if (!text) return or ?? null;
  switch (as) {
    case "length":
      return text.length;
    case "integer":
      return Number(text);
    case "lowercase":
      return text.toLowerCase();
    case "fold":
      return names.foldValue(node!, text === "+");
  }
  return text;
}

// The page or file a node names, whichever way its attributes hold it.
export const referenced = (node: PMNode) =>
  parseReference(referenceSource(node.attrs as Reference));

// Text made by the engine from a node with a built-in's parameters.
export const TEXTS: Record<
  string,
  // `attr`: whether it reads an attribute the definition names.
  { attr?: true; text: (node: PMNode, attr: string) => string }
> = {
  // The alias, else `target > heading`.
  referenceLabel: { text: (node) => referenceLabel(node.attrs as Reference) },
  // What stands between the brackets: `target#heading|alias`.
  referenceSource: { text: (node) => referenceSource(node.attrs as Reference) },
  // An image's alt text without the size and alignment written after it.
  imageAlt: {
    attr: true,
    text: (node, attr) => imageText(node.attrs[attr], 1),
  },
  // What a screen reader says of an embedded file: an image's text or name, else "Embedded name".
  fileEmbedLabel: {
    text: (node) => {
      const { target, alias } = referenced(node);
      if (!isImageTarget(target)) return `Embedded ${target}`;
      return imageText(alias, 0) || target;
    },
  },
};

export function textOf(value: TextValue, node: PMNode): string {
  if (typeof value === "string") return value;
  if ("content" in value) return node.textContent;
  if ("join" in value) return value.join.map((part) => textOf(part, node)).join("");
  let text: string;
  if ("builtin" in value) text = TEXTS[value.builtin]!.text(node, value.attr ?? "");
  else {
    const held = node.attrs[value.attr] as Json | undefined;
    text = held === null || held === undefined ? "" : String(held);
    if (value.as === "capitalised") text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return text || (value.or === undefined ? "" : textOf(value.or, node));
}
