// Evaluates Obsidian Bases expressions (the subset @lydie/contract parses) over one row. Used for
// formula columns and for filter statements Lydie does not model as conditions.
import { ownValue, refOf } from "@lydie/contract";
import type { Expr, PropertyRef } from "@lydie/contract";

import { compareKeys } from "./order.ts";
import type { Key } from "./order.ts";

export class DateValue {
  constructor(
    readonly ms: number,
    // false: a calendar date (no time of day).
    readonly time: boolean,
  ) {}
  toString(): string {
    const iso = new Date(this.ms).toISOString();
    return this.time ? iso : iso.slice(0, 10);
  }
}

export class LinkValue {
  constructor(
    readonly id: string,
    readonly title: string,
    // The page it points at, as a file (`asFile()`), when the view loaded it: a relation's
    // pages are (related.ts). Absent: a file with only a name.
    readonly file?: () => FileValue | null,
  ) {}
  toString(): string {
    return this.title;
  }
}

// What a file value knows about its page. Lydie pages are not files on disk: `path`, `folder`
// and `size` are null, and `links` are the page's relations (frontmatter links), not its body's.
export type FileSource = {
  id: string;
  name: string;
  ctime: string | null;
  mtime: string | null;
  // The page's properties: typed by its collection's schema when the view knows it (dates as
  // dates, relations as links), otherwise as stored.
  properties(): Record<string, Value>;
  tags(): Value[];
  links(): LinkValue[];
};

// A page as Bases' file type (`file`, `link.asFile()`, `file(x)`).
export class FileValue {
  constructor(readonly src: FileSource) {}
  get id(): string {
    return this.src.id;
  }
  toString(): string {
    return this.src.name;
  }
}

export type Value =
  | string
  | number
  | boolean
  | null
  | DateValue
  | LinkValue
  | FileValue
  | Value[]
  | { [key: string]: Value };

export class EvalError extends Error {}

export type Scope = {
  // note.x / bare x
  note(name: string): Value;
  // file.name, file.ctime, file.mtime, file.path, file.folder, file.tags, file.properties
  file(name: string): Value;
  formula(name: string): Value;
  // The row itself as a file: bare `file` (`file.hasTag(…)`, `file.asLink()`).
  self?(): FileValue | null;
  // `file("…")`: a page by id or title among the ones the view loaded.
  fileOf?(name: string): FileValue | null;
  now: number;
  today: string;
};

// Bounds on one evaluation (a formula and the formulas it reads): lists longer than MAX_LIST
// items and text longer than MAX_TEXT characters are errors, and so is an evaluation of more
// than MAX_STEPS steps (nested map/filter/reduce over long lists). The cell is then null.
export const MAX_LIST = 10_000;
export const MAX_TEXT = 100_000;
export const MAX_STEPS = 200_000;

const DURATION =
  /^\s*(-?\d+(?:\.\d+)?)\s*(y|years?|M|months?|d|days?|w|weeks?|h|hours?|m|minutes?|s|seconds?)\s*$/;

export function parseDate(text: string): DateValue | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?/.exec(
      text.trim(),
    );
  if (!m) return null;
  if (!m[4]) return new DateValue(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!), false);
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${m[7] ? `.${m[7]}` : ""}${m[8] ?? "Z"}`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new DateValue(ms, true);
}

export function addDuration(date: DateValue, text: string, sign: 1 | -1): DateValue {
  const m = DURATION.exec(text);
  if (!m) throw new EvalError(`Invalid duration "${text}"`);
  const n = Number(m[1]) * sign;
  const unit = m[2]!;
  const d = new Date(date.ms);
  if (unit === "y" || unit.startsWith("year")) d.setUTCFullYear(d.getUTCFullYear() + n);
  else if (unit === "M" || unit.startsWith("month")) d.setUTCMonth(d.getUTCMonth() + n);
  else {
    const ms =
      unit === "d" || unit.startsWith("day")
        ? 86_400_000
        : unit === "w" || unit.startsWith("week")
          ? 7 * 86_400_000
          : unit === "h" || unit.startsWith("hour")
            ? 3_600_000
            : unit === "m" || unit.startsWith("minute")
              ? 60_000
              : 1000;
    return new DateValue(date.ms + n * ms, date.time || ms < 86_400_000);
  }
  return new DateValue(d.getTime(), date.time);
}

export function isEmptyValue(v: Value | undefined): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (isRecord(v)) return Object.keys(v).length === 0;
  return false;
}

const isRecord = (v: Value | undefined): v is { [key: string]: Value } =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !(v instanceof DateValue) &&
  !(v instanceof LinkValue) &&
  !(v instanceof FileValue);

// The page a link or file value points at, for comparisons.
const pageId = (v: Value): string | null =>
  v instanceof LinkValue || v instanceof FileValue ? v.id : null;

export function truthy(v: Value): boolean {
  if (typeof v === "number") return v !== 0 && !Number.isNaN(v);
  if (typeof v === "string") return v !== "";
  if (Array.isArray(v)) return v.length > 0;
  return v !== null && v !== false;
}

export function equals(a: Value, b: Value): boolean {
  if (a instanceof DateValue && b instanceof DateValue) return a.ms === b.ms;
  if (a instanceof LinkValue || a instanceof FileValue) {
    const id = pageId(b);
    return id !== null ? a.id === id : a.id === b || String(a) === b;
  }
  if (b instanceof LinkValue || b instanceof FileValue) return equals(b, a);
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => equals(x, b[i]!));
  }
  return a === b;
}

// What a value is ordered by: a boolean as 1 or 0, a list by its items, a page by its title, a date
// among text as it is written. `fold`: what is done to text (views ignore case; Bases does not).
export function keyOf(v: Value, fold: (text: string) => string = (text) => text): Key {
  if (typeof v === "number" && !Number.isNaN(v)) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return v.map((x) => keyOf(x, fold));
  // The same moment has one key, with or without a time of day.
  if (v instanceof DateValue) return fold(new DateValue(v.ms, v.ms % 86_400_000 !== 0).toString());
  return fold(Number.isNaN(v) ? "" : toText(v));
}

export const compare = (a: Value, b: Value): number => compareKeys(keyOf(a), keyOf(b));

export function toText(v: Value): string {
  if (v === null) return "";
  if (Array.isArray(v)) return v.map(toText).join(", ");
  if (isRecord(v)) return JSON.stringify(toJson(v));
  return String(v);
}

// JSON-safe form of a value, for query results.
export function toJson(v: Value): unknown {
  if (v instanceof DateValue) return v.toString();
  if (v instanceof LinkValue) return { id: v.id, title: v.title };
  if (v instanceof FileValue) return { id: v.id, title: v.src.name };
  if (Array.isArray(v)) return v.map(toJson);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
  }
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  return v;
}

const asNumber = (v: Value): number => {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  throw new EvalError("Expected a number");
};

const asList = (v: Value): Value[] => (Array.isArray(v) ? v : isEmptyValue(v) ? [] : [v]);

function bounded(list: Value[]): Value[] {
  if (list.length > MAX_LIST) throw new EvalError(`Lists are limited to ${MAX_LIST} items`);
  return list;
}

function boundedText(text: string): string {
  if (text.length > MAX_TEXT) throw new EvalError(`Text is limited to ${MAX_TEXT} characters`);
  return text;
}

function arithmetic(op: string, a: Value, b: Value): Value {
  if (op === "+" && a instanceof DateValue && typeof b === "string") return addDuration(a, b, 1);
  if (op === "-" && a instanceof DateValue && typeof b === "string") return addDuration(a, b, -1);
  if (op === "-" && a instanceof DateValue && b instanceof DateValue) return a.ms - b.ms;
  if (op === "+" && (typeof a === "string" || typeof b === "string")) {
    return boundedText(toText(a) + toText(b));
  }
  if (a === null || b === null) return null;
  const x = asNumber(a);
  const y = asNumber(b);
  switch (op) {
    case "+":
      return x + y;
    case "-":
      return x - y;
    case "*":
      return x * y;
    case "/":
      return y === 0 ? null : x / y;
    default:
      return y === 0 ? null : x % y;
  }
}

type Locals = Record<string, Value>;

const NO_LOCALS: ReadonlySet<string> = new Set();

// The evaluation in progress: steps are counted across the formulas a formula reads, so a
// chain of formulas that doubles at each step stays bounded too. Evaluation is synchronous.
let run: { steps: number } | null = null;

export function evaluate(e: Expr, scope: Scope, locals: Locals = {}): Value {
  if (run) return ev(e, scope, locals);
  run = { steps: 0 };
  try {
    return ev(e, scope, locals);
  } finally {
    run = null;
  }
}

function ev(e: Expr, scope: Scope, locals: Locals): Value {
  if (++run!.steps > MAX_STEPS) throw new EvalError("The formula takes too many steps");
  const names = e.kind === "ident" || e.kind === "member" || e.kind === "index" ? locals : null;
  const ref = names ? refOf(e, hasLocals(names) ? new Set(Object.keys(names)) : NO_LOCALS) : null;
  if (ref) return readRef(ref, scope);
  switch (e.kind) {
    case "literal":
      return e.value;
    case "ident":
      if (Object.hasOwn(locals, e.name)) return locals[e.name]!;
      if (e.name === "file" && scope.self) return scope.self();
      throw new EvalError(`Unknown name "${e.name}"`);
    case "list":
      return bounded(e.items.map((i) => ev(i, scope, locals)));
    case "unary": {
      const v = ev(e.arg, scope, locals);
      return e.op === "!" ? !truthy(v) : v === null ? null : -asNumber(v);
    }
    case "binary": {
      if (e.op === "&&") {
        const l = ev(e.left, scope, locals);
        return truthy(l) ? truthy(ev(e.right, scope, locals)) : false;
      }
      if (e.op === "||") {
        const l = ev(e.left, scope, locals);
        return truthy(l) ? true : truthy(ev(e.right, scope, locals));
      }
      const l = ev(e.left, scope, locals);
      const r = ev(e.right, scope, locals);
      switch (e.op) {
        case "==":
          return equals(l, r);
        case "!=":
          return !equals(l, r);
        case "<":
        case "<=":
        case ">":
        case ">=": {
          if (l === null || r === null) return false;
          const c = compare(l, r);
          return e.op === "<" ? c < 0 : e.op === "<=" ? c <= 0 : e.op === ">" ? c > 0 : c >= 0;
        }
        default:
          return arithmetic(e.op, l, r);
      }
    }
    case "index": {
      const o = ev(e.object, scope, locals);
      const i = ev(e.index, scope, locals);
      if (Array.isArray(o) && typeof i === "number") return o[i < 0 ? o.length + i : i] ?? null;
      if (typeof i === "string") return member(o, i);
      return null;
    }
    case "member":
      return member(ev(e.object, scope, locals), e.property);
    case "call":
      return call(e, scope, locals);
  }
}

function hasLocals(locals: Locals): boolean {
  for (const _ in locals) return true;
  return false;
}

function readRef(ref: PropertyRef, scope: Scope): Value {
  if (ref.ns === "note") return scope.note(ref.name);
  if (ref.ns === "file") return scope.file(ref.name);
  return scope.formula(ref.name);
}

// Fields of a file (Bases' file type), shared by `file.x` and `link.asFile().x`.
export function fileField(f: FileValue, name: string): Value {
  switch (name) {
    case "name":
    case "basename":
      return f.src.name;
    case "ext":
      return "md";
    case "ctime":
      return f.src.ctime ? parseDate(f.src.ctime) : null;
    case "mtime":
      return f.src.mtime ? parseDate(f.src.mtime) : null;
    case "properties":
      return f.src.properties();
    case "tags":
      return f.src.tags();
    case "links":
      return f.src.links();
    default:
      // path, folder, size, embeds, backlinks: not known for a page.
      return null;
  }
}

function member(o: Value, name: string): Value {
  if (o instanceof DateValue) {
    const d = new Date(o.ms);
    const fields: Record<string, number> = {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      millisecond: d.getUTCMilliseconds(),
    };
    return ownValue(fields, name) ?? null;
  }
  if (o instanceof FileValue) return fileField(o, name);
  if (name === "length" && (typeof o === "string" || Array.isArray(o))) return o.length;
  if (isRecord(o)) return Object.hasOwn(o, name) ? o[name]! : null;
  return null;
}

const GLOBAL = new Set([
  "if",
  "date",
  "now",
  "today",
  "number",
  "list",
  "min",
  "max",
  "link",
  "duration",
  "file",
  "escapeHTML",
]);

// The names map/filter/reduce give their expression (Bases': value, index, acc).
export const LAMBDA_METHODS: ReadonlySet<string> = new Set(["map", "filter", "reduce"]);

function call(e: Extract<Expr, { kind: "call" }>, scope: Scope, locals: Locals): Value {
  const args = () => e.args.map((a) => ev(a, scope, locals));
  if (
    e.callee.kind === "ident" &&
    GLOBAL.has(e.callee.name) &&
    !Object.hasOwn(locals, e.callee.name)
  ) {
    switch (e.callee.name) {
      case "if": {
        const [c, a, b] = e.args;
        if (!c || !a) throw new EvalError("if() needs a condition and a value");
        return truthy(ev(c, scope, locals))
          ? ev(a, scope, locals)
          : b
            ? ev(b, scope, locals)
            : null;
      }
      case "now":
        return new DateValue(scope.now, true);
      case "today":
        return parseDate(scope.today);
      case "date": {
        const [v] = args();
        if (v instanceof DateValue) return v;
        return typeof v === "string" ? parseDate(v) : null;
      }
      case "number": {
        const [v] = args();
        if (v instanceof DateValue) return v.ms;
        try {
          return v === null || v === undefined ? null : asNumber(v);
        } catch {
          return null;
        }
      }
      case "list": {
        const [v] = args();
        return asList(v ?? null);
      }
      case "min":
      case "max": {
        const ns = args()
          .filter((v) => v !== null)
          .map(asNumber);
        if (ns.length === 0) return null;
        return e.callee.name === "min" ? Math.min(...ns) : Math.max(...ns);
      }
      case "link": {
        const [v, display] = args();
        const text = (x: Value | undefined) => (x === undefined || x === null ? null : toText(x));
        if (v instanceof LinkValue) return v;
        if (v instanceof FileValue) {
          return new LinkValue(v.id, text(display) ?? v.src.name, () => v);
        }
        const target = unwrapLink(toText(v ?? null));
        return new LinkValue(target, text(display) ?? target);
      }
      case "duration": {
        const [v] = args();
        return typeof v === "string" ? addDuration(new DateValue(0, true), v, 1).ms : null;
      }
      case "file": {
        const [v] = args();
        return asFile(v ?? null, scope);
      }
      case "escapeHTML": {
        const [v] = args();
        return toText(v ?? null).replace(
          /[&<>"']/g,
          (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
        );
      }
    }
  }
  if (e.callee.kind !== "member") throw new EvalError("Unknown function");
  const name = e.callee.property;
  const target = ev(e.callee.object, scope, locals);
  // map / filter / reduce evaluate their argument per item (Bases: `value`, `index`, `acc`). No
  // value reads as an empty list.
  if ((Array.isArray(target) || target === null) && LAMBDA_METHODS.has(name)) {
    const list = target ?? [];
    const body = e.args[0];
    if (!body) throw new EvalError(`${name}() needs an expression`);
    if (name === "reduce") {
      let acc = e.args[1] ? ev(e.args[1], scope, locals) : null;
      list.forEach((value, index) => {
        acc = ev(body, scope, { ...locals, value, index, acc });
      });
      return acc;
    }
    const out: Value[] = [];
    list.forEach((value, index) => {
      const r = ev(body, scope, { ...locals, value, index });
      if (name === "map") out.push(r);
      else if (truthy(r)) out.push(value);
    });
    return bounded(out);
  }
  return method(target, name, args(), scope);
}

// `[[Note]]`, `[[Note|alias]]`, `Note.md` → `Note`.
function unwrapLink(text: string): string {
  const m = /^\[\[([^\]|#]*)(?:[#|][^\]]*)?\]\]$/.exec(text.trim());
  const inner = (m ? m[1]! : text).trim();
  return inner.replace(/\.md$/i, "");
}

function asFile(v: Value, scope: Scope): FileValue | null {
  if (v instanceof FileValue) return v;
  if (v instanceof LinkValue) return v.file?.() ?? scope.fileOf?.(v.id) ?? null;
  if (typeof v === "string") return scope.fileOf?.(unwrapLink(v)) ?? null;
  return null;
}

// Whether `f` links to `other` (a file, a link, or a name or id as text).
function hasLink(f: FileValue, other: Value): boolean {
  const id = pageId(other);
  const name = id === null && typeof other === "string" ? unwrapLink(other).toLowerCase() : null;
  return f.src
    .links()
    .some((l) => (id !== null ? l.id === id : l.id === name || l.title.toLowerCase() === name));
}

const tagText = (v: Value) => toText(v).replace(/^#/, "").toLowerCase();

function numbersOf(list: Value[]): number[] {
  return list.filter((x): x is number => typeof x === "number" && !Number.isNaN(x));
}

function method(t: Value, name: string, a: Value[], scope: Scope): Value {
  const str = (i: number) => toText(a[i] ?? null);
  if (name === "isEmpty") return t instanceof FileValue ? false : isEmptyValue(t);
  if (name === "isTruthy") return truthy(t);
  if (name === "toString") return toText(t);
  if (name === "isType") {
    const type = Array.isArray(t)
      ? "list"
      : t instanceof DateValue
        ? "date"
        : t instanceof LinkValue
          ? "link"
          : t instanceof FileValue
            ? "file"
            : t === null
              ? "null"
              : typeof t;
    return type === str(0);
  }
  if (t instanceof DateValue) {
    if (name === "date") {
      const d = new Date(t.ms);
      return new DateValue(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), false);
    }
    if (name === "time") return new Date(t.ms).toISOString().slice(11, 19);
    if (name === "format") return formatDate(t, a[0] === undefined ? "YYYY-MM-DD" : str(0));
    if (name === "relative") return relative(t.ms - scope.now);
    throw new EvalError(`Unknown date function ${name}()`);
  }
  if (t instanceof LinkValue) {
    if (name === "asFile") return asFile(t, scope);
    if (name === "linksTo") {
      const f = asFile(t, scope);
      return f ? hasLink(f, a[0] ?? null) : false;
    }
    throw new EvalError(`Unknown link function ${name}()`);
  }
  if (t instanceof FileValue) {
    switch (name) {
      case "asLink":
        return new LinkValue(t.id, a[0] === undefined ? t.src.name : str(0), () => t);
      case "hasLink":
        return hasLink(t, a[0] ?? null);
      case "hasProperty": {
        const props = t.src.properties();
        return Object.hasOwn(props, str(0)) && props[str(0)] !== null;
      }
      case "hasTag": {
        const tags = t.src.tags().map(tagText);
        return a.some((v) => {
          const q = tagText(v);
          return tags.some((x) => x === q || x.startsWith(`${q}/`));
        });
      }
      default:
        throw new EvalError(`Unknown file function ${name}()`);
    }
  }
  if (Array.isArray(t)) {
    switch (name) {
      case "contains":
        return t.some((x) => equals(x, a[0] ?? null));
      case "containsAll":
        return a.every((v) => t.some((x) => equals(x, v)));
      case "containsAny":
        return a.some((v) => t.some((x) => equals(x, v)));
      case "join":
        return boundedText(t.map(toText).join(a[0] === undefined ? "," : str(0)));
      case "reverse":
        return [...t].reverse();
      case "slice":
        return t.slice(
          a[0] === undefined ? 0 : asNumber(a[0]),
          a[1] === undefined ? undefined : asNumber(a[1]),
        );
      case "sort":
        return t
          .map((v) => ({ v, key: keyOf(v) }))
          .sort((x, y) => compareKeys(x.key, y.key))
          .map((x) => x.v);
      case "unique":
        return t.filter((x, i) => t.findIndex((y) => equals(x, y)) === i);
      case "flat":
        return bounded(t.flat() as Value[]);
      case "sum":
        return numbersOf(t).reduce((x, y) => x + y, 0);
      case "mean": {
        const ns = numbersOf(t);
        return ns.length ? ns.reduce((x, y) => x + y, 0) / ns.length : null;
      }
      case "median": {
        const ns = numbersOf(t).sort((x, y) => x - y);
        if (!ns.length) return null;
        const m = ns.length >> 1;
        return ns.length % 2 ? ns[m]! : (ns[m - 1]! + ns[m]!) / 2;
      }
      case "stddev": {
        const ns = numbersOf(t);
        if (!ns.length) return null;
        const mean = ns.reduce((x, y) => x + y, 0) / ns.length;
        return Math.sqrt(ns.reduce((x, y) => x + (y - mean) ** 2, 0) / ns.length);
      }
      case "min":
      case "max": {
        const ns = numbersOf(t);
        if (!ns.length) return null;
        return name === "min" ? Math.min(...ns) : Math.max(...ns);
      }
      default:
        throw new EvalError(`Unknown list function ${name}()`);
    }
  }
  if (typeof t === "number") {
    switch (name) {
      case "abs":
        return Math.abs(t);
      case "ceil":
        return Math.ceil(t);
      case "floor":
        return Math.floor(t);
      case "round": {
        const digits = a[0] === undefined ? 0 : asNumber(a[0]);
        const f = 10 ** digits;
        return Math.round(t * f) / f;
      }
      case "toFixed": {
        const digits = a[0] === undefined ? 0 : asNumber(a[0]);
        if (digits < 0 || digits > 100) throw new EvalError("toFixed() takes 0 to 100 digits");
        return t.toFixed(digits);
      }
      default:
        throw new EvalError(`Unknown number function ${name}()`);
    }
  }
  if (typeof t === "string" || t === null) {
    const s = t ?? "";
    switch (name) {
      case "contains":
        return s.includes(str(0));
      case "containsAll":
        return a.every((v) => s.includes(toText(v)));
      case "containsAny":
        return a.some((v) => s.includes(toText(v)));
      case "startsWith":
        return s.startsWith(str(0));
      case "endsWith":
        return s.endsWith(str(0));
      case "lower":
        return s.toLowerCase();
      case "upper":
        return s.toUpperCase();
      case "title":
        return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
      case "trim":
        return s.trim();
      case "replace":
        return boundedText(s.split(str(0)).join(str(1)));
      case "repeat": {
        const n = Math.max(0, Math.floor(asNumber(a[0] ?? 0)));
        if (s.length * n > MAX_TEXT) {
          throw new EvalError(`Text is limited to ${MAX_TEXT} characters`);
        }
        return s.repeat(n);
      }
      case "reverse":
        // Code points, not grapheme clusters: what Obsidian does too.
        return Array.from(s).reverse().join("");
      case "slice":
        return s.slice(
          a[0] === undefined ? 0 : asNumber(a[0]),
          a[1] === undefined ? undefined : asNumber(a[1]),
        );
      case "split": {
        const parts = bounded(s.split(str(0)));
        return a[1] === undefined ? parts : parts.slice(0, asNumber(a[1]));
      }
      default:
        throw new EvalError(`Unknown text function ${name}()`);
    }
  }
  if (isRecord(t)) {
    if (name === "keys") return Object.keys(t);
    if (name === "values") return Object.values(t);
  }
  throw new EvalError(`Unknown function ${name}()`);
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ordinal = (n: number) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
};

// Moment.js format tokens (what Bases' format() takes), in UTC like the rest of the evaluator.
// Text in [brackets] is kept as written.
const FORMAT_TOKENS =
  /\[([^\]]*)\]|YYYY|YY|Q|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|A|a|X|x/g;

function formatDate(v: DateValue, format: string): string {
  const d = new Date(v.ms);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const month = d.getUTCMonth();
  const hour = d.getUTCHours();
  const h12 = hour % 12 || 12;
  return format.replace(FORMAT_TOKENS, (token, literal: string | undefined) => {
    if (literal !== undefined) return literal;
    switch (token) {
      case "YYYY":
        return String(d.getUTCFullYear());
      case "YY":
        return pad(d.getUTCFullYear() % 100);
      case "Q":
        return String(Math.floor(month / 3) + 1);
      case "MMMM":
        return MONTHS[month]!;
      case "MMM":
        return MONTHS[month]!.slice(0, 3);
      case "MM":
        return pad(month + 1);
      case "M":
        return String(month + 1);
      case "Do":
        return ordinal(d.getUTCDate());
      case "DD":
        return pad(d.getUTCDate());
      case "D":
        return String(d.getUTCDate());
      case "dddd":
        return WEEKDAYS[d.getUTCDay()]!;
      case "ddd":
        return WEEKDAYS[d.getUTCDay()]!.slice(0, 3);
      case "dd":
        return WEEKDAYS[d.getUTCDay()]!.slice(0, 2);
      case "d":
        return String(d.getUTCDay());
      case "HH":
        return pad(hour);
      case "H":
        return String(hour);
      case "hh":
        return pad(h12);
      case "h":
        return String(h12);
      case "mm":
        return pad(d.getUTCMinutes());
      case "m":
        return String(d.getUTCMinutes());
      case "ss":
        return pad(d.getUTCSeconds());
      case "s":
        return String(d.getUTCSeconds());
      case "SSS":
        return pad(d.getUTCMilliseconds(), 3);
      case "A":
        return hour < 12 ? "AM" : "PM";
      case "a":
        return hour < 12 ? "am" : "pm";
      case "X":
        return String(Math.floor(v.ms / 1000));
      default:
        return String(v.ms);
    }
  });
}

// Moment.js' fromNow(): "3 days ago", "in 2 hours", "a few seconds ago".
function relative(deltaMs: number): string {
  const s = Math.abs(deltaMs) / 1000;
  const n = (x: number) => Math.round(x);
  const text =
    s < 45
      ? "a few seconds"
      : s < 90
        ? "a minute"
        : s < 45 * 60
          ? `${n(s / 60)} minutes`
          : s < 90 * 60
            ? "an hour"
            : s < 22 * 3600
              ? `${n(s / 3600)} hours`
              : s < 36 * 3600
                ? "a day"
                : s < 26 * 86400
                  ? `${n(s / 86400)} days`
                  : s < 45 * 86400
                    ? "a month"
                    : s < 320 * 86400
                      ? `${n(s / (30.4375 * 86400))} months`
                      : s < 548 * 86400
                        ? "a year"
                        : `${n(s / (365.25 * 86400))} years`;
  return deltaMs < 0 ? `${text} ago` : `in ${text}`;
}
