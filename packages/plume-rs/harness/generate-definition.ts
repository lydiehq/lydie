// Definitions with something wrong in them, or nothing: a whole one with a few of its values
// changed, moved, taken out or put in twice.
import type { Random } from "./random";
import type { Json } from "./runner";

type Place = { holder: Json[] | { [name: string]: Json }; key: string | number };

const words = [
  "",
  "paragraph",
  "heading",
  "listItem",
  "bold",
  "link",
  "level",
  "checked",
  "true",
  "text",
  "container",
  "atom",
  "toggleMark",
  "setBlock",
  "lineAt",
  "insertTable",
  "insertColumns",
  "nothing",
  "2",
  "a b",
  "é",
  "find",
  "table",
  "imageAlt",
  "fold",
  "integer",
  "apple",
  "engine",
  "host",
  "filled",
  "up",
  "block+",
  "nope*",
  "Mod-b",
  "constructor",
];
const members = [
  "extra",
  "arg",
  "value",
  "group",
  "or",
  "as",
  "is",
  "attr",
  "content",
  "join",
  "builtin",
  "in",
  "do",
  "kind",
  "tier",
  "node",
  "mark",
  "attributes",
  "name",
  "length",
  "only",
  "text",
  "alone",
  "type",
  "min",
  "required",
  "2",
];

export function mutateDefinition(random: Random, text: string): string {
  const document = JSON.parse(text) as { [name: string]: Json };
  const places: Place[] = [];
  const walk = (holder: Place["holder"]) => {
    const keys = Array.isArray(holder) ? holder.keys() : Object.keys(holder);
    for (const key of keys) {
      places.push({ holder, key });
      const value = (holder as { [name: string]: Json })[key]!;
      if (typeof value === "object" && value !== null) walk(value as Place["holder"]);
    }
  };
  walk(document);
  // The parts are not alike in size: a place in a small one is as likely as one in a large one.
  const parts = Object.keys(document);
  const place = (): Place => {
    if (random.chance(0.06)) return { holder: document, key: random.pick(parts) };
    const part = document[random.pick(parts)];
    if (typeof part !== "object" || part === null) return random.pick(places);
    let holder = part as Place["holder"];
    for (;;) {
      const keys = Object.keys(holder);
      if (!keys.length) return random.pick(places);
      const key = random.pick(keys);
      const value = (holder as { [name: string]: Json })[key];
      if (typeof value !== "object" || value === null || random.chance(0.2))
        return { holder, key: Array.isArray(holder) ? Number(key) : key };
      holder = value as Place["holder"];
    }
  };
  const value = (): Json =>
    random.weighted<() => Json>([
      [6, () => random.pick(words)],
      [2, () => random.pick([0, 1, -1, 2, 1.5, 1e17, -1e17, 7])],
      [2, () => random.pick([true, false, null])],
      [2, () => random.pick<Json>([[], {}, [""], [{}], ["a", "b", "c"]])],
      [2, () => ({ [random.pick(members)]: random.pick<Json>([1, true, ...words]) })],
      [
        4,
        () => {
          const { holder, key } = place();
          return structuredClone((holder as { [name: string]: Json })[key] ?? null);
        },
      ],
    ])();
  const count = random.int(4);
  for (let i = 0; i < count; i++) {
    const { holder, key } = place();
    const own = holder as { [name: string]: Json };
    random.weighted<() => void>([
      [5, () => void (own[key] = value())],
      [
        3,
        () => {
          if (Array.isArray(holder)) holder.splice(Number(key), 1);
          else delete own[key];
        },
      ],
      [
        3,
        () => {
          if (Array.isArray(holder)) holder.splice(Number(key), 0, value());
          else own[random.pick(members)] = value();
        },
      ],
      // The same once more: two keys, rules or nodes of one name.
      [
        1.5,
        () => {
          if (Array.isArray(holder))
            holder.splice(random.int(holder.length + 1), 0, structuredClone(own[key] ?? null));
          else own[random.pick(Object.keys(holder))] = own[key] ?? null;
        },
      ],
    ])();
  }
  let out = JSON.stringify(document, null, random.pick([0, 1]));
  if (random.chance(0.04)) {
    const at = random.int(out.length);
    out = out.slice(0, at) + random.pick(["", ",", "}", '"', "x"]) + out.slice(at + 1);
  }
  if (random.chance(0.06)) {
    // A member written twice.
    const names = [...out.matchAll(/"([A-Za-z]+)":/g)];
    const found = random.pick(names);
    out = `${out.slice(0, found.index)}"${found[1]}": 1, ${out.slice(found.index)}`;
  }
  return out;
}
