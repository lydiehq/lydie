// Helpers for writing definitions in TypeScript. What they make is the document's data.
import type { Chain, Definition, Key, Rule, Step } from "./format";

export const step = (name: string, params: Record<string, unknown> = {}): Step => ({
  do: name,
  ...params,
});

// One of each kind: a chain is a built-in's name, a step, or several of either.
export type Chained = string | Step | readonly (string | Step)[];
export const chain = (given: Chained): Chain =>
  (Array.isArray(given) ? (given as readonly (string | Step)[]) : [given as string | Step]).map(
    (each) => (typeof each === "string" ? step(each) : each),
  );

export const chains = (given: Record<string, Chained>): Record<string, Chain> =>
  Object.fromEntries(Object.entries(given).map(([name, each]) => [name, chain(each)]));

export const keys = (given: Record<string, Chained>): Key[] =>
  Object.entries(given).map(([key, each]) => ({ key, do: chain(each) }));

export const rule = (
  name: string,
  kind: string,
  match: RegExp,
  params: Record<string, unknown> = {},
): Rule => {
  if (match.flags) throw new Error(`plume: the pattern of "${name}" has flags`);
  return { name, kind, match: match.source, ...params };
};

const ARROWS = ["Up", "Down", "Left", "Right"] as const;

// The definition with its tables drawn as a grid of cells, whose paragraphs are blocks like any
// other, instead of one object each: the cells' keys come ahead of the definition's own.
export function withGrid<D extends Omit<Definition, "schema">>(definition: D): D {
  const { table, tableRow, tableCell, tableHeader } = definition.roles;
  if (!table || !tableRow || !tableCell) return definition;
  const blocks = { ...definition.blocks };
  blocks[table] = { tier: "container", style: { table: "grid" } };
  blocks[tableRow] = { tier: "container", style: { table: "row" } };
  for (const cell of [tableCell, tableHeader])
    if (cell) blocks[cell] = { tier: "container", style: { table: "cell" } };

  const bound = definition.keys.map((each) => ({ ...each }));
  const before = (key: string, first: Step) => {
    const own = bound.filter((each) => each.key === key);
    for (const each of own) each.do = [first, ...each.do];
    if (!own.length) bound.push({ key, do: [first] });
  };
  before("Tab", step("nextCell"));
  before("Shift-Tab", step("previousCell"));
  before("Enter", step("lineBreakInCell"));
  for (const key of ["Enter", "Shift-Enter"]) before(key, step("enterCells"));
  for (const key of ["Backspace", "Delete", "Mod-Backspace", "Mod-Delete"])
    before(key, step("deleteCells"));
  for (const arrow of ARROWS) {
    const direction = arrow.toLowerCase();
    before(`Arrow${arrow}`, step("arrowInTable", { direction }));
    before(`Shift-Arrow${arrow}`, step("selectCells", { direction }));
  }
  return { ...definition, blocks, keys: bound, paste: ["cells", ...definition.paste] };
}
