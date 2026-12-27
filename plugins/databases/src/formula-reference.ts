// The formula editor's reference (LYD-500): the collection's properties and the contract's
// FORMULA_FUNCTIONS as one searchable, grouped list, and what clicking an item inserts at the
// cursor. Pure; the editor is `FormulaEditor` in PropertyMenu.tsx.
import { FORMULA_FUNCTIONS, FORMULA_GROUPS } from "@lydie/plugin-api/databases";
import type { DatabaseProperty, FormulaFunction } from "@lydie/plugin-api/databases";

export type ReferenceItem = {
  id: string;
  group: string;
  label: string;
  signature: string;
  description: string;
  example: string;
  // What a click inserts, and where the cursor goes in it (inside the parentheses of a call that
  // takes arguments).
  insert: string;
  caret: number;
  kind: FormulaFunction["kind"] | "property";
  // A relation: the collection it links to, for a better example.
  relationTo?: string;
};

export const PROPERTIES_GROUP = "Properties";

const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

// How a formula reads a property: computed values and authors under `formula.`, the title and
// times as `file.` fields, everything else under `note.`.
export function propertyRef(p: Pick<DatabaseProperty, "type" | "key">): string {
  if (p.type === "title") return "file.name";
  if (p.type === "createdTime") return "file.ctime";
  if (p.type === "updatedTime") return "file.mtime";
  const ns =
    p.type === "formula" || p.type === "rollup" || p.type === "createdBy" || p.type === "updatedBy"
      ? "formula"
      : "note";
  return IDENT.test(p.key) ? `${ns}.${p.key}` : `${ns}[${JSON.stringify(p.key)}]`;
}

const member = (key: string) => (IDENT.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`);

// An example over a relation, with a property of the linked collection when one fits.
export function relationExample(
  ref: string,
  target: readonly Pick<DatabaseProperty, "type" | "key">[] | null,
): string {
  const of = (key: string) => `value.asFile().properties${member(key)}`;
  const number = target?.find((p) => p.type === "number");
  if (number) return `${ref}.map(${of(number.key)}).sum()`;
  const check = target?.find((p) => p.type === "checkbox");
  if (check) return `${ref}.filter(!${of(check.key)}).length`;
  const other = target?.find((p) =>
    ["text", "select", "status", "date", "url", "email"].includes(p.type),
  );
  if (other) return `${ref}.map(${of(other.key)}).join(", ")`;
  return `${ref}.filter(value.asFile().hasTag("todo")).length`;
}

function propertyItem(p: DatabaseProperty): ReferenceItem {
  const ref = propertyRef(p);
  const relation = p.type === "relation";
  return {
    id: `property:${p.id}`,
    group: PROPERTIES_GROUP,
    label: p.name,
    signature: ref,
    description: relation
      ? "The linked pages, as a list. Open one with value.asFile() to read its properties."
      : p.type === "formula" || p.type === "rollup"
        ? `This page's ${p.type === "rollup" ? "rollup" : "formula"} ${p.name}.`
        : `This page's ${p.name}.`,
    example: relation ? relationExample(ref, null) : ref,
    insert: ref,
    caret: ref.length,
    kind: "property",
    ...(relation && p.config.relation?.databaseId
      ? { relationTo: p.config.relation.databaseId }
      : {}),
  };
}

function functionItem(f: FormulaFunction): ReferenceItem {
  const takesArgs = !f.signature.endsWith("()") && f.kind !== "field";
  const head = f.kind === "function" ? f.name : `.${f.name}`;
  const insert = f.kind === "field" ? head : `${head}()`;
  return {
    id: `${f.group}:${f.name}`,
    group: f.group,
    label: f.name,
    signature: f.signature,
    description: f.description,
    example: f.example,
    insert,
    caret: takesArgs ? insert.length - 1 : insert.length,
    kind: f.kind,
  };
}

// Every item, properties first (all but `exclude`, the formula being edited), then functions by
// group.
export function referenceItems(
  properties: readonly DatabaseProperty[],
  exclude?: string,
): ReferenceItem[] {
  const props = properties.filter((p) => p.id !== exclude).map(propertyItem);
  const fns = FORMULA_GROUPS.flatMap((g) =>
    FORMULA_FUNCTIONS.filter((f) => f.group === g).map(functionItem),
  );
  return [...props, ...fns];
}

// Items matching every word of `query` (name, group, signature or description), grouped in
// order.
export function searchReference(
  items: readonly ReferenceItem[],
  query: string,
): { group: string; items: ReferenceItem[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: { group: string; items: ReferenceItem[] }[] = [];
  for (const item of items) {
    const text = `${item.label} ${item.group} ${item.signature} ${item.description}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const last = out.at(-1);
    if (last?.group === item.group) last.items.push(item);
    else out.push({ group: item.group, items: [item] });
  }
  // Exact name matches first within a group, so "sum" puts sum() before the rest.
  if (words.length === 1) {
    for (const g of out) {
      g.items.sort((a, b) => Number(b.label === words[0]) - Number(a.label === words[0]));
    }
  }
  return out;
}

// `text` with `item` inserted over the selection [start, end): a method or field after a "."
// that is already there does not get another one; a property or function after a name or
// closing bracket gets a space first.
export function insertItem(
  text: string,
  start: number,
  end: number,
  item: Pick<ReferenceItem, "insert" | "caret" | "kind">,
): { text: string; caret: number } {
  let insert = item.insert;
  let caret = item.caret;
  const before = text.slice(0, start);
  if (insert.startsWith(".") && before.endsWith(".")) {
    insert = insert.slice(1);
    caret -= 1;
  } else if (!insert.startsWith(".") && /[\p{L}\p{N}_)\]"']$/u.test(before)) {
    insert = ` ${insert}`;
    caret += 1;
  }
  return { text: before + insert + text.slice(end), caret: start + caret };
}
