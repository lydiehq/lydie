import type {
  ContentMatch,
  Fragment,
  Mark,
  MarkType,
  Node,
  NodeType,
  Schema,
  Slice,
} from "prosemirror-model";
import type { Step, Transform } from "prosemirror-transform";

import { prosemirror } from "./engine";
import { SessionGenerator } from "./generate-session";
import { mixSeed, Random } from "./random";
import { readSchema, Runner } from "./runner";
import type { Json, Op, SchemaJson } from "./runner";
import { namedSchemas, randomSchema } from "./schemas";
import { Session } from "./session";

const { model, transform } = prosemirror;

export type Case = {
  seed: number;
  // The schema's JSON text.
  schema: string;
  // `{ doc, ops }` as JSON text.
  input: string;
  // What ProseMirror answers.
  expected: string;
};

type Known = { text: string; schema: Schema | null; error?: string };

const known = new Map<string, Known>();
const randomSchemaCount = 3000;

// What fillBefore would add to reach the end, without making the nodes.
function requiredTypes(start: ContentMatch): NodeType[] {
  const seen = [start];
  const search = (match: ContentMatch, types: NodeType[]): NodeType[] | null => {
    if (match.validEnd) return types;
    for (let i = 0; i < match.edgeCount; i++) {
      const { type, next } = match.edge(i);
      if (type.isText || type.hasRequiredAttrs() || seen.includes(next)) continue;
      seen.push(next);
      const found = search(next, [...types, type]);
      if (found) return found;
    }
    return null;
  };
  const found = search(start, []);
  if (!found) throw new RangeError("Dead end");
  return found;
}

// A schema that needs endless or enormous documents to be valid is no use for making documents.
function fillable(schema: Schema): boolean {
  for (const type of Object.values(schema.nodes)) {
    if (type.isText) continue;
    let size = 0;
    const measure = (from: NodeType, depth: number): void => {
      if (depth > 12 || ++size > 30) throw new RangeError("Too large");
      const states: ContentMatch[] = [from.contentMatch];
      for (const state of states) {
        for (let i = 0; i < state.edgeCount; i++) {
          const { next } = state.edge(i);
          if (!states.includes(next)) states.push(next);
        }
      }
      if (states.length > 60) throw new RangeError("Too many states");
      for (const state of depth ? states.slice(0, 1) : states)
        for (const next of requiredTypes(state)) measure(next, depth + 1);
    };
    try {
      measure(type, 0);
    } catch {
      return false;
    }
  }
  return true;
}

function usable(json: SchemaJson): boolean {
  try {
    return fillable(readSchema(prosemirror, structuredClone(json)));
  } catch {
    return false;
  }
}

function open(name: string, make: () => object): Known {
  let entry = known.get(name);
  if (!entry) {
    const text = JSON.stringify(make());
    try {
      const schema = readSchema(prosemirror, JSON.parse(text));
      entry = { text, schema: fillable(schema) ? schema : null };
    } catch (error) {
      entry = { text, schema: null, error: (error as Error).name };
    }
    known.set(name, entry);
  }
  return entry;
}

function pickSchema(random: Random): Known {
  const name = random.weighted([
    [22, "test"],
    [4, "standard"],
    [12, "lydie"],
    [8, "hosted"],
    [6, "linebreak"],
    [5, "headAndBody"],
    [5, "titled"],
    [6, "sections"],
    [6, "counted"],
    [26, "random"],
  ]);
  if (name !== "random") return open(name, () => namedSchemas[name]!);
  const index = random.int(randomSchemaCount);
  return open(`random ${index}`, () => {
    const from = new Random(mixSeed(index, 77));
    let made = randomSchema(from);
    // Most random schemas are refused or cannot be filled; keep some of those.
    for (let i = 0; i < 40 && from.chance(0.97) && !usable(made); i++) made = randomSchema(from);
    return made;
  });
}

const chunks = [
  "a",
  "b ",
  "hello",
  "world wide",
  "\n",
  "\r\n",
  "\r",
  "x\ny",
  " ",
  "😀",
  "😁",
  "𝋾",
  "e\u0301",
  "👩‍👧",
  "\ud83d",
  "\ude00",
  "\u0000\u001f",
  '"\\/',
  "\u2028",
  "\u00a0",
  "漢字",
  "𝛿",
  "𝛾",
];

export class Generator {
  constructor(
    readonly random: Random,
    readonly schema: Schema,
  ) {}

  get types() {
    return Object.values(this.schema.nodes);
  }

  text(): string {
    const { random } = this;
    const count = 1 + random.int(4);
    let text = "";
    for (let i = 0; i < count; i++) text += random.pick(chunks);
    return text;
  }

  number(): number {
    const { random } = this;
    if (random.chance(0.3))
      return random.pick([1.5, -0, 1e21, 1e-7, 0.1 + 0.2, -273.15, 123456789012345680000, 5e-324]);
    const digits = Number(random.next().toPrecision(1 + random.int(17)));
    return (random.chance(0.3) ? -1 : 1) * digits * 10 ** (random.int(36) - 11);
  }

  value(like?: unknown): Json {
    const { random } = this;
    if (like !== undefined && random.chance(0.4)) return like as Json;
    if (typeof like === "number" && random.chance(0.6)) return 1 + random.int(4);
    return random.pick<() => Json>([
      () => null,
      () => random.chance(0.5),
      () => random.int(5),
      () => this.number(),
      () => this.number(),
      () => this.text(),
      () => "",
      () => ({ b: random.int(3), "10": "x", "2": [random.int(2), null], a: { c: true } }),
      () => [],
      () => ({}),
    ])();
  }

  attrs(type: NodeType | MarkType, valid = true): { [name: string]: Json } | null {
    const { random } = this;
    const specs = type.spec.attrs;
    if (!specs) return !valid && random.chance(0.3) ? { extra: 1 } : null;
    const attrs: { [name: string]: Json } = {};
    for (const name in specs) {
      const spec = specs[name]!;
      const { validate } = spec;
      if (!valid) {
        if (random.chance(0.8)) attrs[name] = this.value(spec.default);
        continue;
      }
      if ("default" in spec && random.chance(0.4)) continue;
      if (typeof validate !== "string") attrs[name] = this.value(spec.default);
      else if (validate.includes("null") && random.chance(0.3)) attrs[name] = null;
      else if (validate.includes("number")) attrs[name] = 1 + random.int(4);
      else if (validate.includes("boolean")) attrs[name] = random.chance(0.5);
      else attrs[name] = random.pick(["foo", "bar", "", "😀"]);
    }
    return attrs;
  }

  mark(): Mark | null {
    const types = Object.values(this.schema.marks);
    if (!types.length) return null;
    const type = this.random.pick(types);
    return type.create(this.attrs(type));
  }

  marks(parent: NodeType, probability = 0.3): readonly Mark[] {
    let set: readonly Mark[] = [];
    while (this.random.chance(probability)) {
      const mark = this.mark();
      if (mark && parent.allowsMarkType(mark.type)) set = mark.addToSet(set);
    }
    return set;
  }

  // How many nodes may still be made before every node gets the least content it can have.
  #room = 0;

  // A valid node: a random walk of the type's content automaton.
  node(type: NodeType, depth: number, marks: readonly Mark[] = []): Node {
    this.#room--;
    if (this.#room < 0) depth = 0;
    if (type.isText) return this.schema.text(this.text(), marks);
    return type.create(this.attrs(type), this.content(type, depth), marks);
  }

  content(type: NodeType, depth: number): Fragment {
    const { random } = this;
    const nodes: Node[] = [];
    let match = type.contentMatch;
    let budget = type.inlineContent ? 5 : 4;
    while (match.edgeCount) {
      if (match.validEnd && (depth <= 0 || random.chance(budget > 0 ? 0.25 : 0.9))) break;
      // The first type of the shortest end: always taking the default type would go round for ever
      // in `(a | b)* c`.
      const toEnd = depth > 0 && budget-- > 0 ? null : match.fillBefore(model.Fragment.empty, true);
      const next = toEnd?.firstChild?.type ?? match.edge(random.int(match.edgeCount)).type;
      nodes.push(this.node(next, depth - 1, this.marks(type, next.isInline ? 0.4 : 0.15)));
      match = match.matchType(next)!;
    }
    return model.Fragment.fromArray(nodes);
  }

  doc(): Node {
    this.#room = 120;
    return this.node(this.schema.topNodeType, 1 + this.random.int(4));
  }

  // A document that breaks its content expressions, attributes or marks somewhere.
  brokenDoc(): Json {
    const json = this.doc().toJSON() as { content?: Json[] };
    const breakAt = (node: { [key: string]: Json }, depth: number): void => {
      const content = node.content as { [key: string]: Json }[] | undefined;
      if (content?.length && (depth < 1 || this.random.chance(0.6)))
        return breakAt(this.random.pick(content), depth + 1);
      const type = this.random.pick(this.types);
      this.random.pick<() => void>([
        () => (node.type = type.name),
        () => (node.content = [this.node(type, 1).toJSON()]),
        () => delete node.content,
        () => (node.attrs = this.attrs(type, false)),
        () => (node.marks = [{ type: "nothing" }]),
        () =>
          (node.marks = this.marks(type, 0.7)
            .map((mark) => mark.toJSON())
            .reverse()),
        () => (node.marks = "no list"),
        () => (node.content = [null]),
        () => (node.type = "nothing"),
        () => (node.text = ""),
        () => (node.content = "no list"),
      ])();
    };
    breakAt(json as never, 0);
    return json as Json;
  }

  position(doc: Node): number {
    const { random } = this;
    const { size } = doc.content;
    if (random.chance(0.01)) return random.pick([-1, size + 1, size + 7]);
    return random.int(size + 1);
  }

  pair(doc: Node): { from: number; to: number } {
    const { random } = this;
    const { size } = doc.content;
    let from = this.position(doc);
    let to = random.chance(0.35)
      ? Math.min(size, from + random.int(5))
      : random.chance(0.1)
        ? from
        : this.position(doc);
    // The edges of a node, which is where the structure helpers have their cases.
    if (from >= 0 && from <= size && random.chance(0.3)) {
      const $from = doc.resolve(from);
      const depth = random.int($from.depth + 1);
      from = $from.start(depth);
      to = $from.end(depth);
      if (random.chance(0.3) && depth) [from, to] = [from - 1, to + 1];
    }
    if (from > to && !random.chance(0.01)) [from, to] = [to, from];
    return { from, to };
  }

  slice(doc: Node): Slice {
    const { random } = this;
    const source = random.chance(0.4) ? doc : this.doc();
    const { from, to } = this.pair(source);
    const { size } = source.content;
    if (random.chance(0.6)) {
      const inside = (pos: number) => Math.max(0, Math.min(size, pos));
      return source.slice(
        Math.min(inside(from), inside(to)),
        Math.max(inside(from), inside(to)),
        random.chance(0.25),
      );
    }
    const nodes = Array.from({ length: 1 + random.int(2) }, () =>
      this.node(random.pick(this.types), random.int(3)),
    );
    const fragment = model.Fragment.fromArray(nodes);
    const open = model.Slice.maxOpen(fragment);
    const some = (most: number) => (random.chance(0.4) ? 0 : random.int(most + 1));
    const extra = random.chance(0.02) ? 1 : 0;
    return new model.Slice(fragment, some(open.openStart) + extra, some(open.openEnd));
  }

  sliceJson(doc: Node): Json {
    const slice = this.random.chance(0.05) ? model.Slice.empty : this.slice(doc);
    const json = slice.toJSON() as { [key: string]: Json } | null;
    return json && { ...json, openStart: slice.openStart, openEnd: slice.openEnd };
  }

  fragment(count = 3): Json {
    const { random } = this;
    if (random.chance(0.3)) {
      const type = random.pick(this.types.filter((candidate) => !candidate.isText));
      return this.content(type, 1).toJSON();
    }
    const nodes = Array.from({ length: random.int(count + 1) }, () =>
      this.node(random.pick(this.types), random.int(2)),
    );
    return model.Fragment.fromArray(nodes).toJSON();
  }

  // The steps of a random change to the document, often with their numbers moved a little.
  step(doc: Node): Json {
    const { random } = this;
    const { from, to } = this.pair(doc);
    const pos = this.position(doc);
    const mark = this.mark();
    const made = random.weighted<() => Json>([
      [3, () => this.recorded(doc, (tr) => tr.replace(from, to, this.slice(doc)))],
      [2, () => this.recorded(doc, (tr) => tr.deleteRange(from, to))],
      [
        3,
        () => ({
          stepType: "replace",
          from,
          to,
          slice: this.sliceJson(doc),
          ...(random.chance(0.3) ? { structure: true } : {}),
        }),
      ],
      [
        1.5,
        () => {
          const slice = this.slice(doc);
          const gap = [from + random.int(to - from + 1), from + random.int(to - from + 1)];
          return {
            stepType: "replaceAround",
            from,
            to,
            gapFrom: Math.min(...gap),
            gapTo: Math.max(...gap),
            insert: random.int(Math.max(1, slice.size + 1)),
            slice: slice.toJSON(),
            ...(random.chance(0.5) ? { structure: true } : {}),
          };
        },
      ],
      [
        3,
        () =>
          this.recorded(doc, (tr) => {
            const range = tr.doc.resolve(from).blockRange(tr.doc.resolve(to));
            if (!range) return;
            const { findWrapping, liftTarget } = transform;
            const target = liftTarget(range);
            const wrapping = findWrapping(range, random.pick(this.types));
            if (target !== null && random.chance(0.5)) tr.lift(range, target);
            else if (wrapping) tr.wrap(range, wrapping);
          }),
      ],
      [1.5, () => ({ stepType: "addMark", from, to, mark: mark && mark.toJSON() })],
      [1, () => ({ stepType: "removeMark", from, to, mark: mark && mark.toJSON() })],
      [
        1,
        () => ({
          stepType: random.pick(["addNodeMark", "removeNodeMark"]),
          pos,
          mark: mark && mark.toJSON(),
        }),
      ],
      [1, () => this.attrStep(doc, pos)],
      [0.5, () => ({ stepType: "docAttr", attr: "meta", value: this.value() })],
      [0.1, () => ({ stepType: "nothing", from })],
      [
        1,
        () => ({
          stepType: "markSet",
          steps: Array.from({ length: 1 + random.int(3) }, () => ({
            stepType: random.pick(["addMark", "removeMark"]),
            ...this.pair(doc),
            mark: this.mark()?.toJSON() as Json,
          })),
        }),
      ],
    ])();
    if (made && typeof made === "object" && !Array.isArray(made) && random.chance(0.25)) {
      const key = random.pick(["from", "to", "gapFrom", "gapTo", "insert", "pos"]);
      if (typeof made[key] === "number")
        made[key] = Math.max(0, made[key] + random.pick([-1, 1, 2, -2]));
      if (random.chance(0.1)) made.structure = !made.structure;
    }
    return made;
  }

  malformedStep(doc: Node): Json {
    const step = this.step(doc) as { [key: string]: Json };
    const key = this.random.pick(Object.keys(step));
    if (this.random.chance(0.5)) delete step[key];
    else step[key] = this.random.pick<Json>([null, "x", true, [], {}, -1]);
    return step;
  }

  attrStep(doc: Node, pos: number): Json {
    const node = pos >= 0 && pos <= doc.content.size ? doc.nodeAt(pos) : null;
    const attr = this.random.pick([...Object.keys(node?.attrs ?? {}), "level"]);
    return { stepType: "attr", pos, attr, value: this.value(node?.attrs[attr]) };
  }

  recorded(doc: Node, run: (tr: Transform) => void): Json {
    const tr = new transform.Transform(doc);
    try {
      run(tr);
    } catch {
      // The steps before the failure will do.
    }
    const steps = tr.steps as Step[];
    if (!steps.length) return { stepType: "replace", from: 0, to: doc.content.size };
    const index = this.random.chance(0.7) ? 0 : this.random.int(steps.length);
    return steps[index]!.toJSON();
  }

  ranges(): number[] {
    const out: number[] = [];
    let at = 0;
    for (let i = 1 + this.random.int(3); i > 0; i--) {
      at += this.random.int(5);
      const size = this.random.int(4);
      out.push(at, size, this.random.int(4));
      at += size;
    }
    return out;
  }

  mappingParts(depth = 1): Json[] {
    const { random } = this;
    const parts: Json[] = [];
    const count = 1 + random.int(4);
    const maps: { ranges: number[]; inverted: boolean }[] = [];
    for (let i = 0; i < count; i++) {
      const kind = random.next();
      // The mirror of an earlier map, as history and rebasing make them.
      const mirrored = maps.length && kind < 0.35 ? random.int(maps.length) : -1;
      if (mirrored >= 0 && parts.length === maps.length) {
        const { ranges, inverted } = maps[mirrored]!;
        parts.push([inverted ? "map" : "mapInverted", ranges, mirrored]);
        maps.push({ ranges, inverted: !inverted });
      } else if (kind < 0.75 || depth === 0) {
        const ranges = this.ranges();
        const inverted = random.chance(0.2);
        parts.push([inverted ? "mapInverted" : "map", ranges, null]);
        maps.push({ ranges, inverted });
      } else if (kind < 0.8) parts.push(["offset", random.int(7) - 3]);
      else if (kind < 0.85) parts.push(["transform"]);
      else {
        const inner = this.mappingParts(0);
        const from = random.int(inner.length);
        parts.push(
          random.pick<Json>([
            ["mapping", inner],
            ["inverted", inner],
            ["sliced", inner, [from, from + random.int(inner.length - from + 1)]],
          ]),
        );
      }
    }
    return parts;
  }

  positions(): number[] {
    const start = this.random.int(4);
    return Array.from({ length: 12 }, (_, i) => start + i);
  }

  // Before each operation: how much content it may make up.
  refill() {
    this.#room = 60;
  }

  op(doc: Node): Op {
    const { random } = this;
    this.refill();
    const { from, to } = this.pair(doc);
    const range = { from, to };
    const pos = this.position(doc);
    const type = () => random.pick(this.types).name;
    const mark = (): Json => this.mark()?.toJSON() ?? { type: "none" };
    const attrsOf = (name: string) => this.attrs(this.schema.nodes[name]!, random.chance(0.95));
    const textblocks = this.types.filter((candidate) => candidate.isTextblock);
    const textblock = () =>
      textblocks.length && random.chance(0.97) ? random.pick(textblocks).name : type();
    // A boundary between two children, where join and split of blocks happen.
    const boundary = () => {
      const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
      const depth = random.int($pos.depth + 1);
      return depth ? (random.chance(0.5) ? $pos.before(depth) : $pos.after(depth)) : $pos.pos;
    };
    const places = this.places(doc);
    // A position the predicate likes, most of the time.
    const placed = (wanted: readonly number[]) =>
      wanted.length && random.chance(0.8) ? random.pick(wanted) : pos;
    const marked = places.marked.length && random.chance(0.7) ? random.pick(places.marked) : null;
    // Another mark of a type the document has: link over link, comment over comment.
    const similar = (): Json => {
      const type = marked && random.chance(0.6) ? marked.mark.type : null;
      return type ? (type.create(this.attrs(type)).toJSON() as Json) : mark();
    };
    const within = () => {
      if (!places.textblocks.length || random.chance(0.5)) return range;
      const [start, end] = random.pick(places.textblocks);
      const ends = [start + random.int(end - start + 1), start + random.int(end - start + 1)];
      return { from: Math.min(...ends), to: Math.max(...ends) };
    };
    return random.weighted<() => Op>([
      [0.2, () => ({ op: "schema" })],
      [3, () => this.matchOp()],
      [
        0.7,
        () => ({
          op: "parseContent",
          expr: random.pick<() => string>([
            () => randomExpression(random, this.types),
            () => random.pick(["", " ", "  text  *", "(text)", "block{1,", "a||b", "text+*?"]),
          ])(),
        }),
      ],
      [
        1.5,
        () => {
          const name = type();
          const own = this.schema.nodes[name]!;
          const content =
            random.chance(0.5) && !own.isText ? this.content(own, 1).toJSON() : this.fragment();
          return {
            op: "create",
            type: name,
            attrs: attrsOf(name),
            content,
            marks: this.marks(this.schema.topNodeType).map((item) => item.toJSON()),
          };
        },
      ],
      [0.5, () => ({ op: "json" })],
      [0.5, () => ({ op: "check" })],
      [2, () => ({ op: "resolve", pos })],
      [0.3, () => ({ op: "posAtIndex", pos, index: random.int(3), depth: random.pick([null, 0]) })],
      [1.5, () => ({ op: "pair", ...range })],
      [1, () => ({ op: "slice", ...range, parents: random.chance(0.4) })],
      [0.5, () => ({ op: "cut", ...range })],
      [1, () => ({ op: "nodeAt", pos })],
      [3, () => this.replaceOp(doc)],
      [0.7, () => ({ op: "nodesBetween", ...range, skip: random.chance(0.3) ? type() : null })],
      [
        1,
        () => ({
          op: "text",
          ...range,
          separator: random.pick([null, "", "\n", "--"]),
          leaf: random.pick([null, "", "[leaf]"]),
        }),
      ],
      [0.7, () => ({ op: "rangeHasMark", ...range, mark: mark() })],
      [1.5, () => ({ op: "diff", other: this.variant(doc) })],
      [1, () => ({ op: "diffBefore" })],
      [
        1.2,
        () => ({
          op: "canReplace",
          pos,
          start: random.int(4),
          end: random.int(5),
          content: this.fragment(2),
          marks: this.marks(this.schema.topNodeType).map((item) => item.toJSON()),
        }),
      ],
      [
        1,
        () => ({
          op: "markSet",
          marks: Array.from({ length: random.int(4) }, mark),
          mark: mark(),
        }),
      ],
      [
        1,
        () => ({
          op: "sliceOps",
          slice: this.sliceJson(doc),
          at: random.int(6),
          until: random.int(9),
          insert: this.fragment(2),
        }),
      ],
      [7, () => ({ op: "step", step: this.step(doc) })],
      [0.3, () => ({ op: "step", step: this.malformedStep(doc) })],
      [1, () => ({ op: "rebase", step: this.step(doc), back: random.int(4) })],
      [
        1.5,
        () => {
          const step = this.step(doc) as { [key: string]: Json };
          const keys = ["from", "to", "gapFrom", "gapTo", "pos"].filter((key) => key in step);
          const at = keys.length ? (step[random.pick(keys)] as number) : pos;
          const over = random.chance(0.5)
            ? { stepType: "replace", from: at, to: at + random.int(3), slice: this.sliceJson(doc) }
            : this.recorded(doc, (tr) => {
                if (random.chance(0.5)) tr.insert(at, this.node(random.pick(this.types), 1));
                else tr.deleteRange(at, Math.min(doc.content.size, at + random.int(4)));
              });
          return { op: "rebaseOver", step, over };
        },
      ],
      [2, () => this.mergeOp(doc)],
      [0.6, () => ({ op: "mergeLast" })],
      [2, () => ({ op: "invertAll" })],
      [
        1.5,
        () => ({
          op: random.pick(["mapping", "mapping", "invertMapping"]),
          parts: this.mappingParts(),
          positions: this.positions(),
        }),
      ],
      [
        0.8,
        () => ({
          op: "stepMap",
          ranges: this.ranges(),
          inverted: random.chance(0.4),
          positions: this.positions(),
        }),
      ],
      [0.7, () => ({ op: "changedRange" })],
      [7, () => ({ op: "trReplace", ...range, slice: this.sliceJson(doc) })],
      [1.5, () => ({ op: "replaceStep", ...range, slice: this.sliceJson(doc) })],
      [2, () => ({ op: "replaceWith", ...range, content: this.fragment(2) })],
      [6, () => ({ op: "replaceRange", ...range, slice: this.sliceJson(doc) })],
      [
        2.5,
        () => ({
          op: "replaceRangeWith",
          ...(random.chance(0.5) ? { from: pos, to: pos } : range),
          node: this.node(random.pick(this.types), random.int(3)).toJSON(),
        }),
      ],
      [2.5, () => ({ op: "delete", ...range })],
      [3.5, () => ({ op: "deleteRange", ...range })],
      [2, () => ({ op: "insert", pos, content: this.fragment(2) })],
      [
        2.5,
        () => ({ op: "lift", ...range, target: random.chance(0.05) ? random.int(3) : undefined }),
      ],
      [
        2.5,
        () => {
          const name = type();
          return {
            op: "wrap",
            ...range,
            type: name,
            attrs: attrsOf(name),
            force: random.chance(0.1),
          };
        },
      ],
      [
        4,
        () => {
          const name = textblock();
          return {
            op: "setBlockType",
            ...range,
            type: name,
            attrs: attrsOf(name),
            keepAttrs: random.chance(0.2),
          };
        },
      ],
      [
        1.5,
        () => {
          const name = random.chance(0.8) ? type() : null;
          return {
            op: "setNodeMarkup",
            pos: random.chance(0.5) ? boundary() : pos,
            type: name,
            attrs: name ? attrsOf(name) : null,
            marks: random.chance(0.2)
              ? this.marks(this.schema.topNodeType).map((item) => item.toJSON())
              : null,
          };
        },
      ],
      [
        0.7,
        () => {
          const { attr, value } = this.attrStep(doc, pos) as { attr: string; value: Json };
          return { op: "setNodeAttribute", pos, attr, value };
        },
      ],
      [0.4, () => ({ op: "setDocAttribute", attr: "meta", value: this.value() })],
      [1, () => ({ op: "addNodeMark", pos: placed(places.inline), mark: mark() })],
      [
        1,
        () => ({
          op: "removeNodeMark",
          pos: marked ? marked.pos : pos,
          mark: marked ? marked.mark.toJSON() : mark(),
          byType: random.chance(0.5),
        }),
      ],
      [
        3,
        () => {
          const after = random.chance(0.35)
            ? Array.from({ length: 1 + random.int(2) }, () => {
                const name = random.chance(0.8) ? textblock() : type();
                return random.chance(0.15) ? null : { type: name, attrs: attrsOf(name) };
              })
            : undefined;
          return {
            op: "split",
            pos,
            depth: random.weighted([
              [6, 1],
              [3, 2],
              [1, 3],
            ]),
            typesAfter: after,
            force: random.chance(0.05),
          };
        },
      ],
      [
        3,
        () => ({
          op: "join",
          pos: placed(places.between),
          depth: random.chance(0.85) ? 1 : 2,
          force: random.chance(0.07),
        }),
      ],
      [3, () => ({ op: "addMark", ...within(), mark: similar() })],
      [
        2.5,
        () => ({
          op: "removeMark",
          ...(marked && random.chance(0.5)
            ? { from: Math.max(0, marked.pos - random.int(4)), to: marked.pos + 1 }
            : within()),
          mark: random.chance(0.2) ? null : marked ? marked.mark.toJSON() : mark(),
          byType: random.chance(0.4),
        }),
      ],
      [1, () => ({ op: "clearIncompatible", pos: boundary(), type: type() })],
      [2, () => ({ op: "points", pos, slice: this.sliceJson(doc) })],
      [1.5, () => ({ op: "wrappings", ...range })],
    ])();
  }

  places(doc: Node) {
    const inline: number[] = [];
    const between: number[] = [];
    const marked: { pos: number; mark: Mark }[] = [];
    const textblocks: [number, number][] = [];
    doc.descendants((node, pos, _parent, index) => {
      if (node.isInline) inline.push(pos);
      else if (index) between.push(pos);
      if (node.isTextblock) textblocks.push([pos + 1, pos + 1 + node.content.size]);
      for (const mark of node.marks) marked.push({ pos, mark });
    });
    return { inline, between, marked, textblocks };
  }

  matchOp(): Op {
    const { random } = this;
    const type = random.pick(this.types);
    const walked: Node[] = [];
    let match = type.contentMatch;
    for (let i = random.int(4); i > 0 && match.edgeCount; i--) {
      const { type: next, next: to } = match.edge(random.int(match.edgeCount));
      walked.push(this.node(next, 0));
      match = to;
    }
    return {
      op: "match",
      type: type.name,
      content: model.Fragment.fromArray(walked).toJSON(),
      after: this.fragment(2),
      start: random.chance(0.8) ? 0 : 1,
    };
  }

  // Node.replace with a slice whose open sides line up, most of the time.
  replaceOp(doc: Node): Op {
    const { random } = this;
    const { from, to } = this.pair(doc);
    if (random.chance(0.4) || from < 0 || to > doc.content.size || from > to)
      return { op: "replace", from, to, slice: this.sliceJson(doc) };
    const step = this.step(doc) as { from?: number; to?: number; slice?: Json };
    return { op: "replace", from: step.from ?? from, to: step.to ?? to, slice: step.slice ?? null };
  }

  mergeOp(doc: Node): Op {
    const { random } = this;
    const { from, to } = this.pair(doc);
    const simple = (at: number, end: number): Json => ({
      stepType: "replace",
      from: at,
      to: end,
      slice: random.chance(0.3) ? null : { content: [{ type: "text", text: this.text() }] },
    });
    if (random.chance(0.4)) {
      const mark = this.mark()?.toJSON() ?? null;
      const stepType = random.pick(["addMark", "removeMark"]);
      const next = to + random.pick([-1, 0, 0, 1]);
      return {
        op: "merge",
        first: { stepType, from, to, mark },
        second: { stepType, from: next, to: next + random.int(4), mark },
      };
    }
    if (random.chance(0.3)) {
      const [one, two] = [this.slice(doc), this.slice(doc)];
      const json = ({ content, openStart, openEnd }: Slice): Json =>
        ({ content: content.toJSON(), openStart, openEnd }) as Json;
      const start = random.chance(0.6) ? from + one.size : Math.max(0, from - 2);
      return {
        op: "merge",
        first: { stepType: "replace", from, to, slice: json(one) },
        second: {
          stepType: "replace",
          from: start,
          to: random.chance(0.6) ? start : from,
          slice: json(two),
        },
      };
    }
    const first = random.chance(0.8) ? simple(from, to) : this.step(doc);
    const text = (first as { slice?: { content?: { text?: string }[] } })?.slice?.content?.[0]
      ?.text;
    const at = from + (random.chance(0.8) ? (text?.length ?? 0) : 0);
    const second = random.chance(0.8)
      ? simple(at, at + (random.chance(0.5) ? 0 : random.int(3)))
      : simple(Math.max(0, from - 1), from);
    return { op: "merge", first, second };
  }

  // The document with something small changed, for the diff functions.
  variant(doc: Node): Json {
    const { random } = this;
    if (random.chance(0.1)) return this.doc().toJSON() as Json;
    const json = structuredClone(doc.toJSON()) as { [key: string]: Json };
    // One half of a surrogate pair stays the same: where the difference starts is then in doubt.
    const text = JSON.stringify(json);
    const astral = [...text.matchAll(/[😀😁𝛿𝛾𝋾]/gu)];
    if (astral.length && random.chance(0.4)) {
      const { index } = random.pick(astral);
      const other = random.pick(["😀", "😁", "𝛿", "𝛾", "𝋾"]);
      return JSON.parse(text.slice(0, index) + other + text.slice(index + 2)) as Json;
    }
    const visit = (node: { [key: string]: Json }): void => {
      const content = node.content as { [key: string]: Json }[] | undefined;
      if (content?.length && random.chance(0.85)) {
        if (random.chance(0.1)) content.splice(random.int(content.length), 1);
        else visit(random.pick(content));
      } else if (typeof node.text === "string") {
        const at = random.int(node.text.length + 1);
        node.text =
          node.text.slice(0, at) + random.pick(chunks) + node.text.slice(at + random.int(3));
      } else if (node.attrs) node.attrs = { ...(node.attrs as object), level: random.int(3) };
    };
    if (random.chance(0.9)) visit(json);
    return json;
  }
}

function randomExpression(random: Random, types: readonly NodeType[]): string {
  const inline = random.chance(0.5);
  const names = types.filter((type) => type.isInline === inline).map((type) => type.name);
  const name = () => random.pick(names.length ? names : ["text"]);
  const suffix = () => random.pick(["", "", "*", "+", "?", "{2}", "{1,3}", "{0,}", "{0,1}+"]);
  const group = () => `(${name()}${suffix()} ${random.pick(["", "| "])}${name()}${suffix()})`;
  return Array.from({ length: 1 + random.int(3) }, () =>
    random.chance(0.4) ? group() + suffix() : name() + suffix(),
  ).join(random.pick([" ", " | "]));
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Which operations a case has: on a document, on an editor's state, or either.
export type Kind = "document" | "session" | "any";

export function generateCase(seed: number, maxOps = 8, kind: Kind = "any"): Case {
  const random = new Random(seed);
  const session = kind === "session" || (kind === "any" && random.chance(0.6));
  const { text, schema, error } = pickSchema(random);
  const made = (input: object, expected: unknown): Case => ({
    seed,
    schema: text,
    input: JSON.stringify(input),
    expected: JSON.stringify(expected),
  });
  if (error) return made({ doc: null, ops: [] }, [{ error }]);
  if (!schema) {
    // Documents of this schema cannot be made, but its automata can be compared.
    const ops = [{ op: "schema" }];
    const doc = { type: readSchemaTop(text) };
    const runner = new Runner(prosemirror, readSchema(prosemirror, JSON.parse(text)), doc);
    return made(
      { doc, ops },
      ops.map((op) => runner.run(op)),
    );
  }
  const generator = new Generator(random, schema);
  const sessions = session ? new SessionGenerator(generator) : null;
  const lists = sessions?.onlyLists && random.chance(0.6) ? sessions.listDoc() : null;
  const doc = plain(
    lists?.toJSON() ?? (random.chance(0.06) ? generator.brokenDoc() : generator.doc().toJSON()),
  ) as Json;
  const refused = (thrown: unknown) => [{ error: (thrown as Error).name }];
  const ops: Op[] = [];
  const results: unknown[] = [];

  if (sessions) {
    let state;
    let editor: Session;
    try {
      state = plain(sessions.setup(schema.nodeFromJSON(doc)));
      editor = new Session(prosemirror, schema, doc, state);
    } catch (thrown) {
      return made(
        { doc, ops, state: state ?? { time: 0, history: null, plugins: [] } },
        refused(thrown),
      );
    }
    const count = 1 + random.int(maxOps * 2);
    for (let i = 0; i < count && editor.state.doc.content.size < 1200; i++) {
      const op = plain(sessions.op(editor.state));
      ops.push(op);
      results.push(editor.run(op));
    }
    return made({ doc, ops, state }, results);
  }

  let runner: Runner;
  try {
    runner = new Runner(prosemirror, schema, doc);
  } catch (thrown) {
    return made({ doc, ops }, refused(thrown));
  }
  const count = 1 + random.int(maxOps);
  for (let i = 0; i < count; i++) {
    const op = plain(generator.op(runner.doc));
    ops.push(op);
    results.push(runner.run(op));
    if (runner.doc.content.size > 3000) break;
  }
  return made({ doc, ops }, results);
}

function readSchemaTop(text: string): string {
  return (JSON.parse(text) as { topNode?: string }).topNode ?? "doc";
}
