import type { Random } from "./random";
import type { Json } from "./runner";

// What Plume's schemas keep in their attributes, always of the type it should have: JavaScript passes
// another on where a view's text belongs.
const values: { [name: string]: (random: Random) => Json } = {
  level: (random) => 1 + random.int(6),
  start: (random) => random.pick([1, 1, 3, 9]),
  checked: (random) => random.chance(0.5),
  colspan: (random) => random.pick([1, 1, 1, 1, 2, 3]),
  rowspan: (random) => random.pick([1, 1, 1, 1, 2, 3]),
  colwidth: (random) => random.pick([null, null, [80], [80, 120]]),
  align: (random) => random.pick([null, "left", "center", "right"]),
  kind: (random) => random.pick(["note", "tip", "warning", "toggle", "danger", "Other", "bug"]),
  fold: (random) => random.pick([null, "+", "-", "open", "closed"]),
  title: (random) => random.pick([null, "", "Title", "A *b*"]),
  alt: (random) => random.pick([null, "", "alt", "pic|300", "300x200"]),
  src: (random) => random.pick([null, "", "a.png", "https://a.b/c.jpg"]),
  target: (random) => random.pick(["", "Page", "folder/Page", "pic.png"]),
  heading: (random) => random.pick([null, "Head"]),
  alias: (random) => random.pick([null, "Alias"]),
  blockId: (random) => random.pick([null, "b1"]),
  language: (random) => random.pick([null, "ts", "mermaid"]),
  width: (random) => random.pick([null, 0.5, 200]),
  label: (random) => random.pick(["", "1", "note"]),
  source: (random) => random.pick(["", "<b>x</b>", "| a |"]),
  // Links, directives and what is not a block's own.
  href: (random) => random.pick(["https://a.b", "page", ""]),
  name: (random) => random.pick(["box", ""]),
  // The mark that can be on a text several times, and attributes of any JSON.
  id: (random) => random.pick([null, "c1", "c2", "æ–漢😀", ""]),
  data: (random) => anyJson(random, 2),
  tags: (random) => random.pick<Json>([[], ["a"], ["b", "a"]]),
  attrs: (random) => random.pick<Json>([{}, { a: 1 }]),
};

export function anyJson(random: Random, depth: number): Json {
  const key = () => random.pick(["b", "a", "2", "10", "é", "", "a b", "toString"]);
  const some = <T>(make: () => T) => Array.from({ length: random.int(4) }, make);
  return random.weighted<() => Json>([
    [2, () => null],
    [1, () => random.chance(0.5)],
    [2, () => random.pick([0, 1, -1, 2147483647, 2147483648, -2147483649, 63, 64, 1e21])],
    [2, () => random.pick([0.5, 0.1, -2.75, 1e-7, 1.7976931348623157e308])],
    [2, () => random.pick(["", "x", "æøå", "漢字", "😀", "a\nb"])],
    [depth, () => some(() => anyJson(random, depth - 1))],
    [depth, () => Object.fromEntries(some(() => [key(), anyJson(random, depth - 1)]))],
  ])();
}

export function attributeValue(random: Random, name: string): Json {
  const value = values[name];
  if (!value) throw new Error(`What does the attribute ${name} hold?`);
  return value(random);
}
