// Yjs documents compared: the same calls on the JavaScript ones and on the library's, as
// crates/plume-ffi/src/yjs.rs has them.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Native } from "./native";
import type { Json } from "./runner";

type Yjs = typeof import("yjs");
// oxlint-disable-next-line typescript/no-explicit-any -- a type of any events: they are not told apart here
type Shared = InstanceType<typeof import("yjs").AbstractType<any>>;
type Item = NonNullable<Shared["_item"]>;

export type YEdit = {
  op: string;
  root?: string;
  path?: number[];
  [name: string]: Json | undefined;
};

export type YAnswer = {
  updates: { update: string; local: boolean }[];
  state: string;
  vector: string;
  gap: boolean;
  changed: boolean;
  values: Json[];
  error: boolean;
};

export interface Replica {
  edit(edits: YEdit[], together: boolean): YAnswer;
  apply(update: string): YAnswer;
  since(vector: string | null): string;
  close(): void;
}

export interface YEngine {
  name: string;
  open(client: number, gc: boolean): Replica;
  merge(updates: string[]): string;
  diff(update: string, vector: string): string;
  vectorOf(update: string): string;
}

export function nativeYjs(native: Native): YEngine {
  const call = (input: Json): Json => {
    const answer = JSON.parse(native.call("yjs", JSON.stringify(input))) as Json;
    if (answer && typeof answer === "object" && "message" in answer)
      throw new Error(`${String(answer.error)}: ${String(answer.message)}`);
    return answer;
  };
  return {
    name: "native",
    open(client, gc) {
      const doc = call({ open: client, gc });
      return {
        edit: (edits, together) => call({ doc, edits, together } as Json) as unknown as YAnswer,
        apply: (apply) => call({ doc, apply }) as unknown as YAnswer,
        since: (since) => call({ doc, since }) as string,
        close: () => void call({ doc, close: true }),
      };
    },
    merge: (merge) => call({ merge }) as string,
    diff: (diff, vector) => call({ diff, vector }) as string,
    vectorOf: (vectorOf) => call({ vectorOf }) as string,
  };
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

export type YjsEdit = { find: string; replace: string; count?: number };

const source = Bun.fileURLToPath(import.meta.resolve("yjs"));
let root: string | undefined;
let copies = 0;

// Yjs as a copy of its own, for planted bugs.
export async function loadYjs(edits: readonly YjsEdit[] = []): Promise<Yjs> {
  if (!root) {
    const made = mkdtempSync(join(tmpdir(), "plume-yjs-"));
    process.on("exit", () => rmSync(made, { recursive: true, force: true }));
    root = made;
  }
  mkdirSync(root, { recursive: true });
  let text = readFileSync(source, "utf8").replace(
    /from '(lib0\/[a-z0-9-]+)'/g,
    (_, name: string) => `from ${JSON.stringify(Bun.resolveSync(name, source))}`,
  );
  // It says so on the console when it takes another client id, and when it is there twice.
  for (const { find, replace, count = 1 } of [
    ...edits,
    { find: "console.error(e);", replace: "" },
    // Which of an item and what was collected of it comes first is not Yjs's to say but the sort's, and
    // JavaScript's engines differ there from four updates on.
    {
      find: "lazyStructDecoders.sort(",
      replace: "lazyStructDecoders = byHalves(lazyStructDecoders,",
    },
    { find: "logging.print(logging.ORANGE", replace: "void (logging.ORANGE" },
    { find: "if (glo[importIdentifier] === true) {", replace: "if (false) {" },
  ]) {
    const parts = text.split(find);
    if (parts.length !== count + 1)
      throw new Error(`${parts.length - 1} times in Yjs, not ${count}: ${find}`);
    text = parts.join(replace);
  }
  text += `
function byHalves(items, compare) {
  const out = [];
  for (const item of items) {
    let [from, to] = [0, out.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if (compare(item, out[middle]) < 0) to = middle;
      else from = middle + 1;
    }
    out.splice(from, 0, item);
  }
  return out;
}
`;
  const file = join(root, `${copies++}.mjs`);
  writeFileSync(file, text);
  return (await import(file)) as Yjs;
}

export function jsYjs(name: string, Y: Yjs): YEngine {
  const isText = (type: Shared): type is InstanceType<Yjs["Text"]> => type instanceof Y.Text;

  const list = (type: Shared): Json[] => {
    const out: Json[] = [];
    for (let item = type._start; item; item = item.right)
      if (!item.deleted && item.countable)
        for (const own of item.content.getContent() as unknown[])
          out.push(
            item.content instanceof Y.ContentString ? (own as string).charCodeAt(0) : shown(own),
          );
    return out;
  };
  const children = (type: Shared): Shared[] => {
    const out: Shared[] = [];
    for (let item = type._start; item; item = item.right)
      if (!item.deleted && item.content instanceof Y.ContentType) out.push(item.content.type);
    return out;
  };
  const named = (type: Shared): [string, unknown][] =>
    [...type._map].flatMap(([key, item]) =>
      item.deleted ? [] : [[key, item.content.getContent()[item.length - 1]]],
    );
  const typeName = (type: Shared): Json => {
    if (!type._item) return "root";
    const { client, clock } = type._item.id;
    const kind =
      type instanceof Y.XmlElement
        ? type.nodeName
        : isText(type)
          ? "text"
          : type instanceof Y.Array
            ? "array"
            : "map";
    return `${kind} ${client} ${clock}`;
  };
  const shown = (value: unknown): Json => {
    if (value instanceof Y.AbstractType) return typeName(value);
    if (value instanceof Uint8Array) return hex(value);
    if (value instanceof Y.Doc) return value.guid;
    if (typeof value === "bigint") return `big ${value}`;
    if (value === undefined) return "undefined";
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : `${value}`;
    return JSON.parse(
      JSON.stringify(value, (_, own: unknown) => (own instanceof Uint8Array ? [...own] : own)),
    ) as Json;
  };

  const any = (value: Json): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    if (value.$bytes) return new Uint8Array(value.$bytes as number[]);
    if (value.$undefined) return undefined;
    if (value.$number) return Number(value.$number);
    if (value.$big) return BigInt(value.$big as string);
    return value;
  };
  const make = (spec: Json): unknown => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec) || !spec.$type) return any(spec);
    const type =
      spec.$type === "element"
        ? new Y.XmlElement(spec.name as string)
        : spec.$type === "array"
          ? new Y.Array()
          : spec.$type === "map"
            ? new Y.Map()
            : spec.$type === "ytext"
              ? new Y.Text()
              : new Y.XmlText();
    for (const op of (spec.edits ?? []) as unknown as YEdit[]) change(type, op);
    return type;
  };

  const rootOf = (doc: InstanceType<Yjs["Doc"]>, name: string): Shared => {
    if (name === "text") return doc.getText(name);
    if (name === "array") return doc.getArray(name);
    if (name === "map") return doc.getMap(name);
    return doc.getXmlFragment(name);
  };

  const read = (type: Shared, index: number): Json => {
    const names = named(type).map(([key, value]) => [key, shown(value)] as Json);
    if (isText(type)) {
      const delta = (type.toDelta() as { insert: unknown; attributes?: Json }[]).map(
        ({ insert, attributes }) =>
          [
            insert instanceof Y.AbstractType ? typeName(insert) : insert,
            attributes ?? null,
          ] as Json,
      );
      return [names, delta, Y.Text.prototype.toString.call(type), type.length];
    }
    const own = children(type);
    const near = (item: Item | null | undefined) =>
      item?.content instanceof Y.ContentType ? typeName(item.content.type) : null;
    const around = own.map((child) => {
      let [left, right] = [child._item!.left, child._item!.right];
      while (left?.deleted) left = left.left;
      while (right?.deleted) right = right.right;
      return [near(left), near(right), typeName(child.parent as Shared)] as Json;
    });
    let first = type._start;
    while (first?.deleted) first = first.right;
    const got = type instanceof Y.Map ? null : (type as InstanceType<Yjs["Array"]>).get(index);
    // What a list holds of text, when one id was used twice, is told by its units.
    const isUnit = typeof got === "string" && list(type).includes(got.charCodeAt(0));
    const missing = type instanceof Y.Map || (got === undefined && index >= type._length);
    const at = missing ? null : isUnit ? got.charCodeAt(0) : shown(got);
    return [names, list(type), around, near(first), at];
  };

  const change = (type: Shared, op: YEdit): Json => {
    const map = type instanceof Y.Map;
    const element = type instanceof Y.XmlElement || type instanceof Y.XmlText;
    const { wild } = op;
    const length =
      isText(type) || type.doc
        ? Math.max(0, type._length)
        : ((type as unknown as { _prelimContent?: unknown[] })._prelimContent?.length ?? 0);
    const index = wild ? (op.index as number) : ((op.index as number) ?? 0) % (length + 1);
    const len = wild
      ? (op.len as number)
      : Math.min((op.len as number) ?? 0, Math.max(0, length - index));
    const attributes = op.attributes as { [name: string]: Json } | undefined;
    switch (op.op) {
      case "text": {
        if (!isText(type)) return false;
        const value = make(op.value!);
        if (typeof value === "string") type.insert(index, value, attributes);
        else type.insertEmbed(index, value as object, attributes);
        return true;
      }
      case "delete":
        if (map) return false;
        (type as InstanceType<Yjs["Array"]>).delete(index, len);
        return true;
      case "format":
        if (!isText(type)) return false;
        type.format(index, len, attributes!);
        return true;
      case "delta":
        if (!isText(type)) return false;
        type.applyDelta(
          (op.delta as { insert?: Json }[]).map((each) =>
            each.insert === undefined ? each : { ...each, insert: make(each.insert) },
          ),
        );
        return true;
      case "items":
        if (map || isText(type)) return false;
        (type as InstanceType<Yjs["Array"]>).insert(index, (op.items as Json[]).map(make));
        return true;
      case "after": {
        if (!(type instanceof Y.XmlFragment)) return false;
        const own = children(type);
        const at = (op.index as number) % (own.length + 1);
        type.insertAfter(
          at ? (own[at - 1] as never) : null,
          (op.items as Json[]).map(make) as never,
        );
        return true;
      }
      case "set": {
        const value = make(op.value!);
        if (map) type.set(op.name as string, value);
        else if (element) type.setAttribute(op.name as string, value as never);
        else return false;
        return true;
      }
      case "unset":
        if (map) type.delete(op.name as string);
        else if (element) type.removeAttribute(op.name as string);
        else return false;
        return true;
      case "read":
        return read(type, index);
      default:
        return false;
    }
  };

  const edit = (doc: InstanceType<Yjs["Doc"]>, op: YEdit): Json => {
    let type = rootOf(doc, op.root!);
    for (const step of op.path ?? []) {
      const held = [
        ...children(type),
        ...named(type).flatMap(([, value]) => (value instanceof Y.AbstractType ? [value] : [])),
      ];
      if (!held.length) break;
      type = held[step % held.length]!;
    }
    return change(type, op);
  };

  return {
    name,
    open(client, gc) {
      const doc = new Y.Doc({ gc });
      doc.clientID = client;
      let updates: YAnswer["updates"] = [];
      doc.on("update", (update: Uint8Array, _origin, _doc, transaction) =>
        updates.push({ update: hex(update), local: transaction.local }),
      );
      const answer = (run: (values: Json[]) => void): YAnswer => {
        updates = [];
        const before = doc.clientID;
        const values: Json[] = [];
        let error = false;
        try {
          run(values);
        } catch {
          error = true;
        }
        const changed = doc.clientID !== before;
        if (changed) doc.clientID = before + 1000;
        return {
          updates,
          state: hex(Y.encodeStateAsUpdate(doc)),
          vector: hex(Y.encodeStateVector(doc)),
          gap: !!(doc.store.pendingStructs || doc.store.pendingDs),
          changed,
          values,
          error,
        };
      };
      return {
        edit: (edits, together) =>
          answer((values) => {
            const all = () => edits.forEach((op) => values.push(edit(doc, op)));
            if (together) doc.transact(all);
            else all();
          }),
        apply: (update) => answer(() => Y.applyUpdate(doc, bytes(update))),
        since: (vector) => hex(Y.encodeStateAsUpdate(doc, vector ? bytes(vector) : undefined)),
        close: () => doc.destroy(),
      };
    },
    merge: (updates) => hex(Y.mergeUpdates(updates.map(bytes))),
    diff: (update, vector) => hex(Y.diffUpdate(bytes(update), bytes(vector))),
    vectorOf: (update) => hex(Y.encodeStateVectorFromUpdate(bytes(update))),
  };
}
