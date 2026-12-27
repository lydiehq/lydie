import type {
  Attrs,
  ContentMatch,
  Fragment,
  Mark,
  MarkSpec,
  Node,
  NodeSpec,
  NodeType,
  ResolvedPos,
  Schema,
  Slice,
} from "prosemirror-model";
import type { Mapping, MapResult, Step, StepMap, Transform } from "prosemirror-transform";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
// An operation is `{ op, ...arguments }`; `crates/plume-ffi/src/runner.rs` has the same ones.
// oxlint-disable-next-line typescript/no-explicit-any
export type Op = { op: string; [argument: string]: any };

export type Modules = {
  model: typeof import("prosemirror-model");
  transform: typeof import("prosemirror-transform");
  state: typeof import("prosemirror-state");
  history: typeof import("prosemirror-history");
  commands: typeof import("prosemirror-commands");
  lists: typeof import("prosemirror-schema-list");
};

export type SchemaJson = {
  topNode?: string;
  nodes: { [name: string]: NodeSpec };
  marks?: { [name: string]: MarkSpec };
};

type Result = { [key: string]: unknown } | unknown[] | string | number | boolean | null;

export function readSchema({ model }: Modules, json: SchemaJson): Schema {
  const nodes: { [name: string]: NodeSpec } = {};
  for (const name in json.nodes) {
    const spec: NodeSpec = { ...json.nodes[name] };
    // Functions do not cross to another language: in JSON a node's leafText is what it returns.
    const leafText: unknown = spec.leafText;
    if (typeof leafText === "string") spec.leafText = () => leafText;
    nodes[name] = spec;
  }
  return new model.Schema({ ...json, nodes });
}

// The error's class must be the same in every engine. The message is compared only where a
// program gets it as a value: a failed replace and a failed step.
export function failure({ model, transform }: Modules, error: unknown): { [key: string]: string } {
  const { TransformError } = transform as unknown as { TransformError: typeof Error };
  if (error instanceof model.ReplaceError) return { error: "ReplaceError", message: error.message };
  if (error instanceof TransformError) return { error: "TransformError", message: error.message };
  if (error instanceof RangeError) return { error: "RangeError" };
  if (error instanceof TypeError) return { error: "TypeError" };
  if (error instanceof SyntaxError) return { error: "SyntaxError" };
  return { error: "Error" };
}

export class Runner {
  tr: Transform;

  constructor(
    readonly modules: Modules,
    readonly schema: Schema,
    doc: Json,
  ) {
    this.tr = new modules.transform.Transform(modules.model.Node.fromJSON(schema, doc));
  }

  get doc() {
    return this.tr.doc;
  }

  run(op: Op): Result {
    try {
      const handler = handlers[op.op];
      if (!handler) throw new Error(`No operation ${op.op}`);
      return handler(this, op);
    } catch (error) {
      return failure(this.modules, error);
    }
  }

  type(name: string): NodeType {
    return (this.schema as unknown as { nodeType(name: string): NodeType }).nodeType(name);
  }

  mark(json: Json): Mark {
    return this.modules.model.Mark.fromJSON(this.schema, json);
  }

  marks(json: Json[]): readonly Mark[] {
    return json.map((mark) => this.mark(mark));
  }

  node(json: Json): Node {
    return this.modules.model.Node.fromJSON(this.schema, json);
  }

  fragment(json: Json): Fragment {
    return this.modules.model.Fragment.fromJSON(this.schema, json);
  }

  slice(json: Json): Slice {
    return this.modules.model.Slice.fromJSON(this.schema, json);
  }

  step(json: Json): Step {
    return this.modules.transform.Step.fromJSON(this.schema, json);
  }

  range(op: Op) {
    return this.doc.resolve(op.from).blockRange(this.doc.resolve(op.to));
  }

  // Runs a change and says what it did, also when it threw half way.
  change(run: () => unknown): Result {
    const { tr } = this;
    const before = tr.doc;
    const first = tr.steps.length;
    let error: Result = null;
    let value: unknown;
    try {
      value = run();
    } catch (thrown) {
      error = failure(this.modules, thrown);
    }
    const out: { [key: string]: unknown } = {};
    if (error) out.error = error;
    else if (value !== undefined) out.value = value;
    out.steps = tr.steps.slice(first).map((step) => step.toJSON());
    out.maps = tr.steps.slice(first).map((step) => mapJson(step.getMap()));
    out.doc = tr.doc === before ? "same" : tr.doc.toJSON();
    out.shared = tr.doc === before ? "same" : shared(before, tr.doc);
    return out;
  }
}

export function mapJson(map: StepMap) {
  const { inverted, ranges } = map as unknown as { inverted: boolean; ranges: number[] };
  return [inverted, ranges];
}

// Where the new document holds the very nodes of the old one, as [new position, old position].
export function shared(before: Node, after: Node): [number, number][] {
  const known = new Map<Node, number>();
  before.descendants((node, pos) => {
    if (!known.has(node)) known.set(node, pos);
  });
  const out: [number, number][] = [];
  after.descendants((node, pos) => {
    const old = known.get(node);
    if (old === undefined) return true;
    out.push([pos, old]);
    return false;
  });
  return out;
}

export const marksJson = (marks: readonly Mark[]) => marks.map((mark) => mark.toJSON());
const nodeJson = (node: Node | null | undefined) => (node ? node.toJSON() : null);
const fragmentJson = (fragment: Fragment | null) => (fragment ? (fragment.toJSON() ?? []) : null);
const names = (types: readonly { name: string }[]) => types.map((type) => type.name);

export function sliceJson(slice: Slice) {
  return [fragmentJson(slice.content), slice.openStart, slice.openEnd, slice.size];
}

function resultJson(result: MapResult) {
  const { pos, delInfo, recover } = result as MapResult & { delInfo: number; recover: unknown };
  return [
    pos,
    delInfo,
    recover,
    result.deleted,
    result.deletedBefore,
    result.deletedAfter,
    result.deletedAcross,
  ];
}

function statesOf(match: ContentMatch) {
  const seen: ContentMatch[] = [];
  const scan = (state: ContentMatch) => {
    seen.push(state);
    for (let i = 0; i < state.edgeCount; i++) {
      const { next } = state.edge(i);
      if (!seen.includes(next)) scan(next);
    }
  };
  scan(match);
  return seen;
}

function matchJson(match: ContentMatch) {
  const states = statesOf(match);
  return states.map((state) => {
    const edges = [];
    for (let i = 0; i < state.edgeCount; i++) {
      const { type, next } = state.edge(i);
      edges.push([type.name, states.indexOf(next)]);
    }
    return [state.validEnd, edges, state.defaultType?.name ?? null];
  });
}

function posJson($pos: ResolvedPos) {
  const path = [];
  for (let d = 0; d <= $pos.depth; d++) {
    path.push([
      $pos.node(d).type.name,
      $pos.index(d),
      $pos.indexAfter(d),
      $pos.start(d),
      $pos.end(d),
      d ? $pos.before(d) : null,
      d ? $pos.after(d) : null,
    ]);
  }
  return {
    pos: $pos.pos,
    depth: $pos.depth,
    parentOffset: $pos.parentOffset,
    textOffset: $pos.textOffset,
    path,
    nodeBefore: nodeJson($pos.nodeBefore),
    nodeAfter: nodeJson($pos.nodeAfter),
    marks: marksJson($pos.marks()),
    text: String($pos),
  };
}

function invertAll(runner: Runner) {
  const { tr } = runner;
  const back = new runner.modules.transform.Transform(tr.doc);
  const steps = [];
  for (let i = tr.steps.length - 1; i >= 0; i--) {
    const inverted = tr.steps[i]!.invert(tr.docs[i]!);
    steps.push(inverted.toJSON());
    back.step(inverted);
  }
  return { steps, doc: back.doc.toJSON(), eq: back.doc.eq(tr.before) };
}

// Builds a mapping from the parts an operation lists, with their mirrors.
function buildMapping(runner: Runner, parts: Json[][]): Mapping {
  const { Mapping: MappingClass, StepMap } = runner.modules.transform;
  const mapping = new MappingClass();
  for (const [kind, a, b] of parts as [string, never, never][]) {
    if (kind === "map") mapping.appendMap(new StepMap(a), b ?? undefined);
    else if (kind === "mapInverted") mapping.appendMap(new StepMap(a).invert(), b ?? undefined);
    else if (kind === "offset") mapping.appendMap(StepMap.offset(a));
    else if (kind === "mapping") mapping.appendMapping(buildMapping(runner, a));
    else if (kind === "sliced")
      mapping.appendMapping(buildMapping(runner, a).slice(b[0] as number, b[1] as number));
    else if (kind === "inverted") mapping.appendMappingInverted(buildMapping(runner, a));
    else if (kind === "transform") mapping.appendMapping(runner.tr.mapping);
    else throw new Error(`No mapping part ${kind}`);
  }
  return mapping;
}

function mappingJson(mapping: Mapping, positions: number[]) {
  return {
    maps: mapping.maps.map(mapJson),
    range: [mapping.from, mapping.to],
    mirrors: mapping.maps.map((_, i) => mapping.getMirror(i) ?? null),
    results: positions.map((pos) => [
      pos,
      mapping.map(pos, -1),
      mapping.map(pos, 1),
      resultJson(mapping.mapResult(pos, -1)),
      resultJson(mapping.mapResult(pos, 1)),
    ]),
  };
}

type Wrapper = { type: NodeType; attrs?: Attrs | null };
const wrappersJson = (wrappers: readonly Wrapper[] | null) =>
  wrappers && wrappers.map(({ type, attrs }) => [type.name, attrs ?? null]);

function typesAfter(runner: Runner, op: Op): (Wrapper | null)[] | undefined {
  return op.typesAfter?.map(
    (after: { type: string; attrs: Attrs | null } | null) =>
      after && { type: runner.type(after.type), attrs: after.attrs },
  );
}

const handlers: { [op: string]: (runner: Runner, op: Op) => Result } = {
  schema({ schema }) {
    return {
      nodes: Object.values(schema.nodes).map((type) => ({
        name: type.name,
        match: matchJson(type.contentMatch),
        flags: [
          type.isBlock,
          type.isText,
          type.isInline,
          type.isTextblock,
          type.isLeaf,
          type.isAtom,
          type.inlineContent,
          type.hasRequiredAttrs(),
        ],
        whitespace: type.whitespace,
        marks: type.markSet && names(type.markSet),
        attrs: (type as unknown as { defaultAttrs: Attrs | null }).defaultAttrs,
        compatible: Object.values(schema.nodes)
          .filter((other) => type.compatibleContent(other))
          .map((other) => other.name),
      })),
      marks: Object.values(schema.marks).map((type) => ({
        name: type.name,
        excludes: Object.values(schema.marks)
          .filter((other) => type.excludes(other))
          .map((other) => other.name),
        attrs:
          (type as unknown as { instance: Mark | null }).instance &&
          (type as unknown as { instance: Mark }).instance.attrs,
      })),
      top: schema.topNodeType.name,
      linebreak: schema.linebreakReplacement?.name ?? null,
    };
  },

  // The content matcher by itself: walk `types`, then ask everything of the state.
  match(runner, op) {
    let match: ContentMatch | null = runner.type(op.type).contentMatch;
    match = match.matchFragment(runner.fragment(op.content));
    if (!match) return null;
    const after = runner.fragment(op.after);
    const start = Math.min(op.start, after.childCount);
    return {
      state: statesOf(runner.type(op.type).contentMatch).indexOf(match),
      validEnd: match.validEnd,
      defaultType: match.defaultType?.name ?? null,
      fill: fragmentJson(match.fillBefore(after, false, start)),
      fillToEnd: fragmentJson(match.fillBefore(after, true, start)),
      wrapping: Object.values(runner.schema.nodes).map((type) => {
        const wrapping = match!.findWrapping(type);
        return wrapping && names(wrapping);
      }),
    };
  },
  // A content expression against the schema's nodes, which also covers what does not parse.
  parseContent({ modules, schema }, op) {
    return matchJson(
      (
        modules.model.ContentMatch as unknown as {
          parse: (expr: string, nodes: Schema["nodes"]) => ContentMatch;
        }
      ).parse(op.expr, schema.nodes),
    );
  },
  create(runner, op) {
    const type = runner.type(op.type);
    const args = [op.attrs, runner.fragment(op.content), runner.marks(op.marks)] as const;
    const attempt = (make: () => Node | null) => {
      try {
        return nodeJson(make());
      } catch (error) {
        return failure(runner.modules, error);
      }
    };
    return {
      create: attempt(() => type.create(...args)),
      checked: attempt(() => type.createChecked(...args)),
      filled: attempt(() => type.createAndFill(...args)),
      valid: type.validContent(args[1]),
    };
  },

  json: ({ doc }) => ({ doc: doc.toJSON(), text: String(doc), size: doc.content.size }),
  check({ doc }) {
    doc.check();
    return true;
  },
  resolve: ({ doc }, op) => posJson(doc.resolve(op.pos)),
  posAtIndex: ({ doc }, op) => doc.resolve(op.pos).posAtIndex(op.index, op.depth),
  pair({ doc }, op) {
    const $from = doc.resolve(op.from);
    const $to = doc.resolve(op.to);
    const range = $from.blockRange($to);
    const across = $from.marksAcross($to);
    return {
      sharedDepth: $from.sharedDepth(op.to),
      sameParent: $from.sameParent($to),
      max: $from.max($to).pos,
      min: $from.min($to).pos,
      marksAcross: across && marksJson(across),
      range: range && [
        range.depth,
        range.start,
        range.end,
        range.startIndex,
        range.endIndex,
        range.parent.type.name,
      ],
    };
  },
  slice: ({ doc }, op) => sliceJson(doc.slice(op.from, op.to, op.parents)),
  cut: ({ doc }, op) => nodeJson(doc.cut(op.from, op.to)),
  nodeAt({ doc }, op) {
    const node = doc.nodeAt(op.pos);
    const after = doc.childAfter(op.pos);
    const found = [nodeJson(after.node), after.index, after.offset];
    const before = doc.childBefore(op.pos);
    return [nodeJson(node), found, [nodeJson(before.node), before.index, before.offset]];
  },
  replace(runner, op) {
    const { doc } = runner;
    const result = doc.replace(op.from, op.to, runner.slice(op.slice));
    return { doc: result.toJSON(), shared: shared(doc, result) };
  },
  nodesBetween({ doc }, op) {
    const out: Json[] = [];
    doc.nodesBetween(op.from, op.to, (node, pos, parent, index) => {
      out.push([node.type.name, pos, parent && parent.type.name, index]);
      return node.type.name !== op.skip;
    });
    return out;
  },
  text({ doc }, op) {
    const node = doc.nodeAt(op.from);
    return [
      doc.textBetween(op.from, op.to, op.separator, op.leaf),
      doc.textContent,
      node && node.textContent,
      node && node.isText ? node.textBetween(1, op.to) : null,
      ...doc.children.map((child) => child.textContent),
    ];
  },
  rangeHasMark(runner, op) {
    const mark = runner.mark(op.mark);
    return [
      runner.doc.rangeHasMark(op.from, op.to, mark),
      runner.doc.rangeHasMark(op.from, op.to, mark.type),
    ];
  },
  diff(runner, op) {
    const { doc } = runner;
    const other = runner.node(op.other);
    return {
      eq: doc.eq(other),
      start: doc.content.findDiffStart(other.content),
      end: doc.content.findDiffEnd(other.content),
      append: other.isLeaf || doc.canAppend(other),
    };
  },
  // The document against the one it was made from, which it shares nodes with.
  diffBefore({ tr }) {
    const { content } = tr.before;
    return {
      eq: tr.doc.eq(tr.before),
      start: content.findDiffStart(tr.doc.content),
      end: content.findDiffEnd(tr.doc.content),
    };
  },
  canReplace(runner, op) {
    const { parent } = runner.doc.resolve(op.pos);
    const from = Math.min(op.start, parent.childCount);
    const to = Math.min(Math.max(op.end, from), parent.childCount);
    const content = runner.fragment(op.content);
    return [
      parent.canReplace(from, to, content),
      parent.canReplace(from, to, content, Math.min(1, content.childCount)),
      ...Object.values(runner.schema.nodes).map((type) =>
        parent.canReplaceWith(from, to, type, runner.marks(op.marks)),
      ),
    ];
  },
  markSet(runner, op) {
    const { Mark } = runner.modules.model;
    const marks = runner.marks(op.marks);
    let set: readonly Mark[] = Mark.none;
    for (const mark of marks) set = mark.addToSet(set);
    const mark = runner.mark(op.mark);
    const added = mark.addToSet(set);
    const removed = mark.removeFromSet(set);
    return {
      set: marksJson(set),
      sorted: marksJson(Mark.setFrom(marks)),
      added: marksJson(added),
      addedSame: added === set,
      removed: marksJson(removed),
      removedSame: removed === set,
      removedType: marksJson(mark.type.removeFromSet(set)),
      isIn: [mark.isInSet(set), !!mark.type.isInSet(set)],
      sameSet: Mark.sameSet(set, marks),
      allowed: Object.values(runner.schema.nodes).map((type) => [
        type.allowsMarks(set),
        marksJson(type.allowedMarks(set)),
      ]),
    };
  },
  sliceOps(runner, op) {
    const { model } = runner.modules;
    const slice = runner.slice(op.slice) as Slice & {
      insertAt(pos: number, fragment: Fragment): Slice | null;
      removeBetween(from: number, to: number): Slice;
    };
    const attempt = (make: () => unknown) => {
      try {
        return make();
      } catch (error) {
        return failure(runner.modules, error);
      }
    };
    return {
      json: slice.toJSON(),
      eq: [slice, model.Slice.maxOpen(slice.content)].map((other) =>
        slice.eq(new model.Slice(runner.slice(op.slice).content, other.openStart, other.openEnd)),
      ),
      text: String(slice),
      open: sliceJson(model.Slice.maxOpen(slice.content)),
      openIsolating: sliceJson(model.Slice.maxOpen(slice.content, false)),
      inserted: attempt(() => {
        const inserted = slice.insertAt(op.at, runner.fragment(op.insert));
        return inserted && sliceJson(inserted);
      }),
      removed: attempt(() => sliceJson(slice.removeBetween(op.at, op.until))),
    };
  },

  step(runner, op) {
    const step = runner.step(op.step);
    const before = runner.doc;
    const attempt = (make: () => unknown) => {
      try {
        return make();
      } catch (error) {
        return failure(runner.modules, error);
      }
    };
    return {
      json: step.toJSON(),
      inverted: attempt(() => step.invert(before).toJSON()),
      result: runner.change(() => runner.tr.maybeStep(step).failed),
    };
  },
  // A step made for the document as it was `back` steps ago, mapped over what came after.
  rebase(runner, op) {
    const { tr } = runner;
    const from = Math.max(0, tr.steps.length - op.back);
    const base = tr.docs[from] ?? tr.doc;
    const step = runner.step(op.step);
    const mapped = step.map(tr.mapping.slice(from));
    if (!mapped) return null;
    const result = mapped.apply(tr.doc);
    const applied = step.apply(base);
    return {
      step: mapped.toJSON(),
      failed: result.failed,
      doc: nodeJson(result.doc),
      base: applied.failed ?? nodeJson(applied.doc),
    };
  },
  // Two steps made for this document: the first mapped over the second.
  rebaseOver(runner, op) {
    const { doc } = runner;
    const over = runner.step(op.over);
    const mapped = runner.step(op.step).map(over.getMap());
    const other = over.apply(doc);
    if (!mapped || !other.doc) return [mapped && mapped.toJSON(), other.failed];
    const result = mapped.apply(other.doc);
    return [mapped.toJSON(), other.failed, result.failed, nodeJson(result.doc)];
  },
  merge(runner, op) {
    const first = runner.step(op.first);
    const second = runner.step(op.second);
    const json = (step: Step | null) => step && step.toJSON();
    return [json(first.merge(second)), json(second.merge(first))];
  },
  mergeLast({ tr }) {
    return tr.steps.slice(1).map((step, i) => tr.steps[i]!.merge(step)?.toJSON() ?? null);
  },
  invertAll,
  mapping: (runner, op) => mappingJson(buildMapping(runner, op.parts), op.positions),
  invertMapping: (runner, op) => mappingJson(buildMapping(runner, op.parts).invert(), op.positions),
  stepMap(runner, op) {
    let map = new runner.modules.transform.StepMap(op.ranges);
    if (op.inverted) map = map.invert();
    const ranges: number[][] = [];
    map.forEach((...range) => ranges.push(range));
    return {
      ranges,
      text: String(map),
      results: (op.positions as number[]).map((pos) => {
        const results = [map.mapResult(pos, -1), map.mapResult(pos, 1)];
        const internal = map as unknown as {
          recover(value: number): number;
          touches(pos: number, value: number): boolean;
        };
        return results.map((result) => {
          const { recover } = result as unknown as { recover: number | null };
          return [
            resultJson(result),
            recover === null ? null : internal.recover(recover),
            recover === null ? null : internal.touches(pos, recover),
          ];
        });
      }),
    };
  },
  changedRange: ({ tr }) => tr.changedRange(),

  trReplace: (r, op) => r.change(() => void r.tr.replace(op.from, op.to, r.slice(op.slice))),
  replaceStep(r, op) {
    const step = r.modules.transform.replaceStep(r.doc, op.from, op.to, r.slice(op.slice));
    return step && step.toJSON();
  },
  replaceWith: (r, op) =>
    r.change(() => void r.tr.replaceWith(op.from, op.to, r.fragment(op.content))),
  replaceRange: (r, op) =>
    r.change(() => void r.tr.replaceRange(op.from, op.to, r.slice(op.slice))),
  replaceRangeWith: (r, op) =>
    r.change(() => void r.tr.replaceRangeWith(op.from, op.to, r.node(op.node))),
  delete: (r, op) => r.change(() => void r.tr.delete(op.from, op.to)),
  deleteRange: (r, op) => r.change(() => void r.tr.deleteRange(op.from, op.to)),
  insert: (r, op) => r.change(() => void r.tr.insert(op.pos, r.fragment(op.content))),
  lift: (r, op) =>
    r.change(() => {
      const range = r.range(op);
      if (!range) return "no range";
      const target = r.modules.transform.liftTarget(range);
      const depth = op.target ?? target;
      if (depth !== null) r.tr.lift(range, depth);
      return target;
    }),
  wrap: (r, op) =>
    r.change(() => {
      const range = r.range(op);
      if (!range) return "no range";
      const { findWrapping } = r.modules.transform;
      const found = findWrapping(range, r.type(op.type), op.attrs);
      const wrappers = op.force ? [{ type: r.type(op.type), attrs: op.attrs }] : found;
      if (wrappers) r.tr.wrap(range, wrappers);
      return wrappersJson(found);
    }),
  setBlockType: (r, op) =>
    r.change(() => {
      const attrs = op.keepAttrs ? (node: Node) => ({ ...node.attrs, ...op.attrs }) : op.attrs;
      r.tr.setBlockType(op.from, op.to, r.type(op.type), attrs);
    }),
  setNodeMarkup: (r, op) =>
    r.change(
      () =>
        void r.tr.setNodeMarkup(
          op.pos,
          op.type && r.type(op.type),
          op.attrs,
          op.marks ? r.marks(op.marks) : undefined,
        ),
    ),
  setNodeAttribute: (r, op) =>
    r.change(() => void r.tr.setNodeAttribute(op.pos, op.attr, op.value)),
  setDocAttribute: (r, op) => r.change(() => void r.tr.setDocAttribute(op.attr, op.value)),
  addNodeMark: (r, op) => r.change(() => void r.tr.addNodeMark(op.pos, r.mark(op.mark))),
  removeNodeMark: (r, op) =>
    r.change(() => {
      const mark = r.mark(op.mark);
      r.tr.removeNodeMark(op.pos, op.byType ? mark.type : mark);
    }),
  split: (r, op) =>
    r.change(() => {
      const after = typesAfter(r, op);
      const can = r.modules.transform.canSplit(r.doc, op.pos, op.depth, after);
      if (can || op.force) r.tr.split(op.pos, op.depth, after);
      return can;
    }),
  join: (r, op) =>
    r.change(() => {
      const can = r.modules.transform.canJoin(r.doc, op.pos);
      if (can || op.force) r.tr.join(op.pos, op.depth);
      return can;
    }),
  addMark: (r, op) => r.change(() => void r.tr.addMark(op.from, op.to, r.mark(op.mark))),
  removeMark: (r, op) =>
    r.change(() => {
      const mark = op.mark && r.mark(op.mark);
      r.tr.removeMark(op.from, op.to, op.byType && mark ? mark.type : mark);
    }),
  clearIncompatible: (r, op) =>
    r.change(() => void r.tr.clearIncompatible(op.pos, r.type(op.type))),
  points(r, op) {
    const { canJoin, canSplit, dropPoint, insertPoint, joinPoint } = r.modules.transform;
    const slice = r.slice(op.slice);
    return {
      insert: Object.values(r.schema.nodes).map((type) => insertPoint(r.doc, op.pos, type)),
      join: [joinPoint(r.doc, op.pos, -1) ?? null, joinPoint(r.doc, op.pos, 1) ?? null],
      canJoin: canJoin(r.doc, op.pos),
      canSplit: [1, 2, 3].map((depth) => canSplit(r.doc, op.pos, depth)),
      drop: dropPoint(r.doc, op.pos, slice),
    };
  },
  wrappings(r, op) {
    const range = r.range(op);
    if (!range) return null;
    const { findWrapping, liftTarget } = r.modules.transform;
    return {
      lift: liftTarget(range),
      wrap: Object.values(r.schema.nodes).map((type) => wrappersJson(findWrapping(range, type))),
    };
  },
};

export const operations = Object.keys(handlers);
