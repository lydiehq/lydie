// Select, multi-select and status options: where one goes in the property's order (what sorting and
// grouping follow), and the settings that name one. Pure; used by the runtime and the UI.
import { MAX_FORMER_NAMES } from "./entities.ts";
import type {
  DatabaseProperty,
  FilterNode,
  FormerName,
  GroupBy,
  PropertyType,
  SelectOption,
  StatusGroup,
  ViewConfig,
} from "./entities.ts";

// Status options are shown by group, in this order.
export const STATUS_GROUPS = [
  "todo",
  "inProgress",
  "complete",
] as const satisfies readonly StatusGroup[];

export const statusGroupOf = (option: Pick<SelectOption, "group">): StatusGroup =>
  option.group ?? "todo";

/**
 * The index at which an option joins `options` (a list without it): before `beforeId`, else last;
 * a status option last in its group, so that sorting follows the order the groups are shown in.
 */
export function optionIndex(
  type: DatabaseProperty["type"],
  options: readonly SelectOption[],
  option: Pick<SelectOption, "group">,
  beforeId: string | null = null,
): number {
  const before = beforeId ? options.findIndex((o) => o.id === beforeId) : -1;
  if (before !== -1) return before;
  if (type !== "status") return options.length;
  const rank = (o: Pick<SelectOption, "group">) => STATUS_GROUPS.indexOf(statusGroupOf(o));
  const last = options.map(rank).lastIndexOf(rank(option));
  if (last !== -1) return last + 1;
  const next = options.findIndex((o) => rank(o) > rank(option));
  return next === -1 ? options.length : next;
}

export const OPTION_TYPES: readonly PropertyType[] = ["select", "multiSelect", "status"];

/** What option names are compared by: no case, no outer spaces, composed letters. */
export const optionKey = (name: string): string =>
  name.normalize("NFC").trim().toLowerCase().normalize("NFC");

const formersOf = <T extends Pick<SelectOption, "formerNames">>(options: readonly T[]) =>
  options
    .flatMap((option) => (option.formerNames ?? []).map((former) => ({ option, ...former })))
    .sort((a, b) => (a.until < b.until ? -1 : a.until > b.until ? 1 : 0));

/**
 * The option a written name means. `madeAt`: when it was written, if that was before now: a name that
 * an option lost since is read as of then. Otherwise the option called that, and then the one that was
 * called that last. Spelled exactly so comes before the same name in another case.
 */
export function findOption<T extends Pick<SelectOption, "name" | "formerNames">>(
  options: readonly T[],
  name: string,
  madeAt?: string,
): T | null {
  const key = optionKey(name);
  const spelled = [(other: string) => other === name, (other: string) => optionKey(other) === key];
  const formers = formersOf(options);
  for (const is of spelled) {
    const then = madeAt && formers.find((former) => former.until > madeAt && is(former.name));
    const found = then ? then.option : options.find((option) => is(option.name));
    if (found) return found;
  }
  for (const is of spelled) {
    const last = formers.filter((former) => is(former.name)).at(-1);
    if (last) return last.option;
  }
  return null;
}

/**
 * The option called exactly `name`, or called that last. For text whose time nobody knows, and which is not
 * to be read as more than it says: another program's file, or a value an undo puts back.
 */
export const findSpelledOption = (
  options: readonly SelectOption[],
  name: string,
): SelectOption | null =>
  options.find((option) => option.name === name) ??
  formersOf(options)
    .filter((former) => former.name === name)
    .at(-1)?.option ??
  null;

type OptionProperty = Pick<DatabaseProperty, "type" | "config">;

function withNames<V>(p: OptionProperty, value: V, find: (name: string) => SelectOption | null): V {
  if (!OPTION_TYPES.includes(p.type) || !p.config.options) return value;
  const named = (item: unknown) => (typeof item === "string" ? (find(item)?.name ?? item) : item);
  if (!Array.isArray(value)) return named(value) as V;
  const next = value.map(named);
  return next.some((item, i) => item !== value[i]) ? ([...new Set(next)] as V) : value;
}

/** A value with the options it names called what they are called now; names of none stay as they are. */
export const withOptionNames = <V>(p: OptionProperty, value: V, madeAt?: string): V =>
  withNames(p, value, (name) => findOption(p.config.options!, name, madeAt));

/** The same, by `findSpelledOption`. */
export const withSpelledOptionNames = <V>(p: OptionProperty, value: V): V =>
  p.config.options?.some((o) => o.formerNames)
    ? withNames(p, value, (name) => findSpelledOption(p.config.options!, name))
    : value;

/** `option` with the names `before` had, and with the one it gets another for at `renamedAt`. */
export function withFormerNames(
  option: SelectOption,
  before: SelectOption | undefined,
  renamedAt?: string,
): SelectOption {
  const { formerNames: own, ...rest } = option;
  const all: FormerName[] = [...(before?.formerNames ?? []), ...(own ?? [])];
  if (before && renamedAt && before.name !== option.name)
    all.push({ name: before.name, until: renamedAt });
  if (all.length === 0) return rest;
  const formerNames = [...new Map(all.map((f) => [`${f.until} ${f.name}`, f]))]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, former]) => former)
    .slice(-MAX_FORMER_NAMES);
  return { ...rest, formerNames };
}

/** `options` with the former names the same ones have in `before`, which an older app leaves out. */
export const keepFormerNames = (
  options: readonly SelectOption[],
  before: readonly SelectOption[],
): SelectOption[] =>
  options.map((option) =>
    withFormerNames(
      option,
      before.find((o) => o.id === option.id),
    ),
  );

// Renames: filters and groups hold option names, as rows do. `names`: new names by old ones, all at once.

export function renameOptionsInFilter<T extends FilterNode | null>(
  filter: T,
  propertyId: string,
  names: ReadonlyMap<string, string>,
): T {
  if (!filter) return filter;
  if (filter.type === "group") {
    const children = filter.children.map((c) => renameOptionsInFilter(c, propertyId, names));
    return children.every((c, i) => c === filter.children[i]) ? filter : { ...filter, children };
  }
  if (filter.type !== "condition" || filter.propertyId !== propertyId) return filter;
  const renamed = <V>(value: V) =>
    typeof value === "string" ? (names.get(value) ?? value) : value;
  if (Array.isArray(filter.value)) {
    if (!filter.value.some((v) => renamed(v) !== v)) return filter;
    return { ...filter, value: [...new Set(filter.value.map(renamed))] };
  }
  const value = renamed(filter.value);
  return value === filter.value ? filter : { ...filter, value };
}

/** `filter` with the option's new name; the same object when it does not name the option. */
export const renameOptionInFilter = <T extends FilterNode | null>(
  filter: T,
  propertyId: string,
  from: string,
  to: string,
): T => renameOptionsInFilter(filter, propertyId, new Map([[from, to]]));

function renameOptionsInGroup<T extends GroupBy | null | undefined>(
  group: T,
  propertyId: string,
  names: ReadonlyMap<string, string>,
): T {
  if (!group || group.propertyId !== propertyId) return group;
  const isNamed = (k: string | null) => k !== null && names.has(k);
  if (!group.order?.some(isNamed) && !group.collapsed?.some(isNamed)) return group;
  const rename = (keys: GroupBy["order"]) =>
    keys?.map((k) => (k === null ? k : (names.get(k) ?? k)));
  return {
    ...group,
    ...(group.order ? { order: rename(group.order) } : {}),
    ...(group.collapsed ? { collapsed: rename(group.collapsed) } : {}),
  };
}

/**
 * A view's settings (or part of them) with the option's new name in its filter and groups; the same
 * object when they do not name the option. Expressions are left as written.
 */
export function renameOptionsInView<
  T extends Partial<Pick<ViewConfig, "filter" | "groupBy" | "subGroupBy">>,
>(config: T, propertyId: string, names: ReadonlyMap<string, string>): T {
  const next = { ...config };
  if (config.filter) next.filter = renameOptionsInFilter(config.filter, propertyId, names);
  if (config.groupBy) next.groupBy = renameOptionsInGroup(config.groupBy, propertyId, names);
  if (config.subGroupBy)
    next.subGroupBy = renameOptionsInGroup(config.subGroupBy, propertyId, names);
  return next.filter === config.filter &&
    next.groupBy === config.groupBy &&
    next.subGroupBy === config.subGroupBy
    ? config
    : next;
}

export const renameOptionInView = <
  T extends Partial<Pick<ViewConfig, "filter" | "groupBy" | "subGroupBy">>,
>(
  config: T,
  propertyId: string,
  from: string,
  to: string,
): T => renameOptionsInView(config, propertyId, new Map([[from, to]]));
