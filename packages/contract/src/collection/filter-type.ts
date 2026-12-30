import type {
  DatabaseProperty,
  Expr,
  FilterType,
  PropertyRef,
  PropertyType,
  RollupFunction,
} from "../database/index.ts";
import { LIST_TYPES, refOf, tryParseExpression } from "../database/index.ts";

type Typed = Pick<DatabaseProperty, "id" | "type" | "key" | "config">;

// What a formula or rollup gives.
type Result = "number" | "date" | "checkbox" | "text" | "list";

export type FilterLookup = {
  properties: readonly Typed[];
  // What a rollup reads from the related collection, where that is loaded.
  target?: (rollup: Typed) => { property: Typed; lookup: FilterLookup } | null;
};

// The type a property is filtered as: its own, or for a computed one that of its result. One whose
// result cannot be told beforehand stays "formula" or "rollup", which take every operator.
export function filterType(property: Typed, lookup: FilterLookup): FilterType {
  return property.type === "formula" || property.type === "rollup"
    ? (resultOf(property, lookup, new Set()) ?? property.type)
    : property.type;
}

function resultOf(p: Typed, lookup: FilterLookup, seen: ReadonlySet<string>): Result | null {
  if (p.type !== "formula" && p.type !== "rollup") return storedResult(p.type);
  if (seen.has(p.id)) return null;
  const inside = new Set([...seen, p.id]);
  if (p.type === "rollup") return rollupResult(p, lookup, inside);
  const expression = tryParseExpression(p.config.expression ?? "");
  return expression && expressionResult(expression, (ref) => refResult(ref, lookup, inside));
}

function storedResult(type: PropertyType): Result | null {
  switch (type) {
    case "number":
    case "uniqueId":
      return "number";
    case "date":
    case "createdTime":
    case "updatedTime":
      return "date";
    case "checkbox":
      return "checkbox";
    case "button":
      return null;
    default:
      return LIST_TYPES.includes(type) ? "list" : "text";
  }
}

const VALUE_OF_TARGET = new Set<RollupFunction>(["min", "max", "earliest", "latest"]);

function rollupResult(p: Typed, lookup: FilterLookup, seen: ReadonlySet<string>): Result | null {
  const fn = p.config.rollup?.function;
  if (!fn) return null;
  if (fn === "showOriginal" || fn === "showUnique") return "list";
  if (!VALUE_OF_TARGET.has(fn)) return "number";
  const target = lookup.target?.(p);
  if (!target) return null;
  const result = resultOf(target.property, target.lookup, seen);
  // One item of the list: an option, a name or a page where it is stored.
  if (result === "list") return LIST_TYPES.includes(target.property.type) ? "text" : null;
  const measures = fn === "min" || fn === "max";
  return measures && result && result !== "date" ? "number" : result;
}

function refResult(
  { ns, name }: PropertyRef,
  lookup: FilterLookup,
  seen: ReadonlySet<string>,
): Result | null {
  if (ns === "file") return FILE_FIELDS[name] ?? null;
  const computed = (p: Typed) =>
    ["formula", "rollup", "createdBy", "updatedBy", "button"].includes(p.type);
  const p = lookup.properties.find((x) => x.key === name && computed(x) === (ns === "formula"));
  return p ? resultOf(p, lookup, seen) : null;
}

const FILE_FIELDS: Partial<Record<string, Result>> = {
  name: "text",
  basename: "text",
  ext: "text",
  ctime: "date",
  mtime: "date",
  tags: "list",
  links: "list",
};

const named = (result: Result, names: string) => names.split(" ").map((n) => [n, result] as const);

const FUNCTIONS: ReadonlyMap<string, Result> = new Map([
  ...named("date", "date now today"),
  ...named("number", "number min max duration"),
  ...named("list", "list"),
  ...named("text", "link file escapeHTML"),
]);
const METHODS: ReadonlyMap<string, Result> = new Map([
  ...named("checkbox", "isEmpty isTruthy isType contains containsAll containsAny startsWith"),
  ...named("checkbox", "endsWith hasLink hasProperty hasTag linksTo"),
  ...named("text", "toString time format relative join toFixed lower upper title trim replace"),
  ...named("text", "repeat asFile asLink"),
  ...named("number", "abs ceil floor round sum mean median stddev min max"),
  ...named("list", "map filter sort unique flat split keys values"),
  ...named("date", "date"),
]);
const FIELDS = new Set("length year month day hour minute second millisecond".split(" "));

const isNothing = (e: Expr | undefined) => !e || (e.kind === "literal" && e.value === null);

// Null where it depends on the page, as a formula that gives a number or a text.
export function expressionResult(
  e: Expr,
  read: (ref: PropertyRef) => Result | null,
): Result | null {
  const of = (x: Expr) => expressionResult(x, read);
  const ref = refOf(e);
  if (ref) return read(ref);
  switch (e.kind) {
    case "literal":
      if (e.value === null) return null;
      return typeof e.value === "number"
        ? "number"
        : typeof e.value === "boolean"
          ? "checkbox"
          : "text";
    case "list":
      return "list";
    case "unary":
      return e.op === "!" ? "checkbox" : "number";
    case "binary": {
      if (e.op === "*" || e.op === "/" || e.op === "%") return "number";
      if (e.op !== "+" && e.op !== "-") return "checkbox";
      const [left, right] = [of(e.left), of(e.right)];
      if (left === "date" && right === "text") return "date";
      if (e.op === "+" && (left === "text" || right === "text")) return "text";
      return left && right ? "number" : null;
    }
    case "member":
      return FIELDS.has(e.property) &&
        !(e.object.kind === "member" && e.object.property === "properties")
        ? "number"
        : null;
    case "call": {
      if (e.callee.kind === "ident") {
        if (e.callee.name !== "if") return FUNCTIONS.get(e.callee.name) ?? null;
        const given = e.args.slice(1, 3).filter((x) => !isNothing(x));
        const [first, second = first] = given.map(of);
        return first === second ? (first ?? null) : null;
      }
      if (e.callee.kind !== "member") return null;
      const { property, object } = e.callee;
      return property === "slice" || property === "reverse"
        ? of(object)
        : (METHODS.get(property) ?? null);
    }
    default:
      return null;
  }
}
