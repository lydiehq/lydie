import type { DefinitionInput, PropertyInput, ViewInput } from "@lydie/contract";
import { generateKeyBetween } from "fractional-indexing";
import * as Y from "yjs";

// A page that is a collection has its definition in the page's document, not the `.base` file's
// text: that names the folder, so it differs with where a device has the page. Each property and
// view is its own key, so two people adding one at once both land.
export const DATABASE = "database";

const CONFIG = "config";
const DELETED = "deleted";
const PROPERTY = "p:";
const VIEW = "v:";

type Part = { o: string; v: string };

// JSON whose text does not depend on the order keys were written in.
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function parts<T>(map: Y.Map<unknown>, prefix: string): { key: string; o: string; value: T }[] {
  const out: { key: string; o: string; value: T }[] = [];
  for (const [key, part] of map as Y.Map<Part>) {
    if (key.startsWith(prefix)) out.push({ key, o: part.o, value: JSON.parse(part.v) as T });
  }
  return out.sort((a, b) =>
    a.o !== b.o ? (a.o < b.o ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
}

export function readDatabase(ydoc: Y.Doc): DefinitionInput | null {
  const map = ydoc.getMap(DATABASE);
  const config = map.get(CONFIG);
  if (typeof config !== "string" || map.get(DELETED) === true) return null;
  const properties: PropertyInput[] = [];
  const keys = new Set<string>();
  for (const { value } of parts<PropertyInput>(map, PROPERTY)) {
    // Made on two devices at once: a collection has one title, and no two properties share a key.
    if (value.type === "title" && properties.some((p) => p.type === "title")) continue;
    let { key, name } = value;
    for (let i = 1; keys.has(key); i++) {
      key = `${value.key} ${i}`;
      name = `${value.name} ${i}`;
    }
    keys.add(key);
    properties.push({ ...value, key, name });
  }
  return {
    config: JSON.parse(config) as DefinitionInput["config"],
    properties,
    views: parts<ViewInput>(map, VIEW).map(({ value }) => value),
  };
}

function writeParts(
  map: Y.Map<unknown>,
  prefix: string,
  from: readonly { id: string }[],
  to: readonly { id: string }[],
) {
  const before = new Map(from.map((x) => [x.id, stableJson(x)]));
  const kept = new Set(to.map((x) => x.id));
  for (const { id } of from) if (!kept.has(id)) map.delete(prefix + id);
  let previous: string | null = null;
  for (const [i, item] of to.entries()) {
    const key = prefix + item.id;
    const text = stableJson(item);
    const known = map.get(key) as Part | undefined;
    let o = known?.o;
    if (o === undefined || (previous !== null && o <= previous)) {
      let upper: string | null = null;
      for (const later of to.slice(i + 1)) {
        const at = (map.get(prefix + later.id) as Part | undefined)?.o;
        if (at !== undefined && (previous === null || at > previous)) {
          upper = at;
          break;
        }
      }
      o = generateKeyBetween(previous, upper);
    }
    const changed: boolean = before.get(item.id) !== text;
    if (!known || known.o !== o || (changed && known.v !== text)) {
      map.set(key, { o, v: changed || !known ? text : known.v });
    }
    previous = o;
  }
}

// The collection changed on this device from `from` to `to`: only what differs is written.
export function writeDatabase(
  ydoc: Y.Doc,
  from: DefinitionInput | null,
  to: DefinitionInput | null,
  origin?: unknown,
): void {
  const map = ydoc.getMap(DATABASE);
  ydoc.transact(() => {
    if (!to) {
      if (from) map.set(DELETED, true);
      return;
    }
    if (map.get(DELETED) === true) map.set(DELETED, false);
    const config = stableJson(to.config);
    if ((!from || stableJson(from.config) !== config) && map.get(CONFIG) !== config) {
      map.set(CONFIG, config);
    }
    writeParts(map, PROPERTY, from?.properties ?? [], to.properties);
    writeParts(map, VIEW, from?.views ?? [], to.views);
  }, origin);
}
