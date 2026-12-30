// Cases for `session.ts`: what a person, a host and collaborators do to one editor, in turn.
import type { Node, NodeType } from "prosemirror-model";
import type { EditorState } from "prosemirror-state";

import { prosemirror } from "./engine";
import type { Generator } from "./generate";
import type { Json, Op } from "./runner";
import type { Part, SessionSetup } from "./session";

const simpleCommands = [
  "deleteSelection",
  "joinBackward",
  "joinForward",
  "joinTextblockBackward",
  "joinTextblockForward",
  "selectNodeBackward",
  "selectNodeForward",
  "joinUp",
  "joinDown",
  "lift",
  "newlineInCode",
  "exitCode",
  "createParagraphNear",
  "liftEmptyBlock",
  "splitBlock",
  "splitBlockKeepMarks",
  "selectParentNode",
  "selectAll",
  "selectTextblockStart",
  "selectTextblockEnd",
];

export class SessionGenerator {
  // Some sessions only edit lists, one key after the other, which is how they get deep.
  readonly onlyLists: boolean;

  constructor(readonly generator: Generator) {
    const items = generator.types.some((type) => /item/i.test(type.name));
    this.onlyLists = items && generator.random.chance(0.25);
  }

  // Lists in lists, each item with a line of text first; null where the schema has no such lists.
  listDoc(): Node | null {
    const { random, generator } = this;
    const { schema, types } = generator;
    const accepts = (type: NodeType, child: NodeType) => !!type.contentMatch.matchType(child);
    const items = types.filter((type) => /item/i.test(type.name));
    const list = (depth: number): Node => {
      const type = random.pick(types.filter((type) => items.some((item) => accepts(type, item))));
      const item = random.pick(items.filter((item) => accepts(type, item)));
      const line = item.contentMatch.defaultType!;
      return type.createChecked(
        null,
        Array.from({ length: 1 + random.int(3) }, () =>
          item.createChecked(null, [
            line.createChecked(null, random.chance(0.7) ? schema.text(generator.text()) : null),
            ...(depth < 3 && random.chance(0.5) ? [list(depth + 1)] : []),
          ]),
        ),
      );
    };
    try {
      return schema.topNodeType.createChecked(null, [
        list(0),
        ...(random.chance(0.4) ? [list(1)] : []),
      ]);
    } catch {
      return null;
    }
  }

  listOp(doc: Node): Op {
    const { random, generator } = this;
    const command = (name: string, args = {}): Op => ({ op: "command", name, ...args });
    const items = this.items();
    return random.weighted<() => Op>([
      [2, () => ({ op: "tr", parts: [{ do: "insertText", text: generator.text() }] })],
      [3, () => ({ op: "tr", parts: [{ do: "select", selection: this.selection(doc) }] })],
      [2, () => command("wrapInList", { type: this.list().name, attrs: null })],
      [5, () => command("splitListItem", { items, attrs: null })],
      [4, () => command("sinkListItem", { items })],
      [3, () => command("liftListItem", { items })],
      [
        2.5,
        () =>
          command(random.pick(["joinBackward", "joinBackward", "joinForward", "liftEmptyBlock"])),
      ],
      [1, () => command("splitBlock")],
      [1.5, () => command("undo")],
    ])();
  }

  get random() {
    return this.generator.random;
  }

  setup(doc: Node): SessionSetup {
    const { random } = this;
    const setup: SessionSetup = {
      time: random.pick([0, 1000, 5000]),
      history: random.chance(0.05)
        ? null
        : {
            ...(random.chance(0.3) ? { depth: random.pick([1, 2, 3]) } : {}),
            ...(random.chance(0.4) ? { newGroupDelay: random.pick([1, 100, 1000]) } : {}),
          },
      plugins: [
        ...random.some(["trailing", "append", "refuse"], 0.35),
        ...(random.chance(0.2) ? ["preserve"] : []),
      ],
    };
    if (random.chance(0.8)) setup.selection = this.selection(doc);
    if (random.chance(0.15)) setup.storedMarks = this.marks();
    return setup;
  }

  marks(): Json[] {
    const top = this.generator.schema.topNodeType;
    return this.generator.marks(top, 0.6).map((mark) => mark.toJSON() as Json);
  }

  selection(doc: Node): Json {
    const { random } = this;
    const places = this.generator.places(doc);
    // Nested blocks, where lists and lifting have their cases.
    const nested = places.textblocks.filter(([start]) => doc.resolve(start).depth > 2);
    const textblocks = nested.length && random.chance(0.5) ? nested : places.textblocks;
    const { NodeSelection } = prosemirror.state;
    // Most commands look for the edges of blocks.
    const inside = () => {
      const [start, end] = random.pick(textblocks);
      return random.weighted<() => number>([
        [3, () => start],
        [3, () => end],
        [4, () => start + random.int(end - start + 1)],
      ])();
    };
    const kind = random.next();
    if (textblocks.length && kind < 0.75) {
      const anchor = inside();
      return { type: "text", anchor, head: random.chance(0.6) ? anchor : inside() };
    }
    if (kind < 0.92) {
      const nodes: number[] = [];
      doc.descendants((node, pos) => {
        if (NodeSelection.isSelectable(node)) nodes.push(pos);
      });
      if (nodes.length) return { type: "node", anchor: random.pick(nodes) };
    }
    if (kind < 0.97) return { type: "all" };
    const { from, to } = this.generator.pair(doc);
    return random.chance(0.8)
      ? { type: "text", anchor: from, head: to }
      : { type: "node", anchor: from };
  }

  items(): string[] {
    const { random } = this;
    const { types } = this.generator;
    const items = types.filter((type) => /item/i.test(type.name));
    if (this.onlyLists) return items.map((type) => type.name);
    if (!items.length || random.chance(0.1)) return [random.pick(types).name];
    return (random.chance(0.3) ? items : [random.pick(items)]).map((type) => type.name);
  }

  list(): NodeType {
    const { random } = this;
    const { types } = this.generator;
    const lists = types.filter((type) => /list$/i.test(type.name));
    return random.pick(lists.length && random.chance(0.9) ? lists : types);
  }

  command(depth = 0): Op {
    const { random, generator } = this;
    const { types } = generator;
    const op = (name: string, args: { [name: string]: unknown } = {}): Op => ({
      op: "command",
      name,
      ...args,
    });
    const attrsOf = (type: NodeType) => generator.attrs(type, random.chance(0.95));
    const textblocks = types.filter((type) => type.isTextblock);
    const block = () => random.pick(textblocks.length ? textblocks : types);
    return random.weighted<() => Op>([
      [depth ? 2 : 9, () => op("undo")],
      [depth ? 1 : 6, () => op("redo")],
      [0.5, () => op(random.pick(["undoNoScroll", "redoNoScroll"]))],
      [14, () => op(random.pick(simpleCommands))],
      [
        2,
        () => {
          const type = random.pick(types);
          return op("wrapIn", { type: type.name, attrs: attrsOf(type) });
        },
      ],
      [
        2,
        () => {
          const type = block();
          return op("setBlockType", { type: type.name, attrs: attrsOf(type) });
        },
      ],
      [
        4,
        () => {
          const mark = generator.mark();
          if (!mark) return op("selectAll");
          const options = {
            ...(random.chance(0.4) ? { removeWhenPresent: random.chance(0.3) } : {}),
            ...(random.chance(0.4) ? { enterInlineAtoms: random.chance(0.3) } : {}),
            ...(random.chance(0.3) ? { includeWhitespace: true } : {}),
          };
          return op("toggleMark", { mark: mark.toJSON(), options });
        },
      ],
      [
        1,
        () => {
          const type = block();
          return op("splitBlockAs", {
            type: type.name,
            attrs: attrsOf(type),
            always: random.chance(0.4),
          });
        },
      ],
      [
        2.5,
        () => {
          const type = this.list();
          return op("wrapInList", { type: type.name, attrs: attrsOf(type) });
        },
      ],
      [
        2.5,
        () =>
          op(random.pick(["splitListItem", "splitListItemKeepMarks"]), {
            items: this.items(),
            attrs: random.chance(0.2) ? { checked: true } : null,
          }),
      ],
      [2.5, () => op("liftListItem", { items: this.items() })],
      [2.5, () => op("sinkListItem", { items: this.items() })],
      [
        depth ? 0 : 1.5,
        () =>
          op("autoJoin", {
            inner: this.command(1),
            joinable: random.some(types, 0.6).map((type) => type.name),
          }),
      ],
      [
        depth ? 0 : 1.5,
        () => op("chain", { inner: [this.command(1), this.command(1), this.command(1)] }),
      ],
    ])();
  }

  part(doc: Node, first: boolean): Part {
    const { random, generator } = this;
    const range = generator.pair(doc);
    const mark = () => generator.mark()?.toJSON() ?? { type: "none" };
    return random.weighted<() => Part>([
      // After a change the document is another one, and most selections do not fit it.
      [first ? 5 : 1, () => ({ do: "select", selection: this.selection(doc) })],
      [
        6,
        () => ({
          do: "insertText",
          text: random.chance(0.1) ? "" : generator.text(),
          ...(random.chance(0.4) ? range : {}),
        }),
      ],
      [2, () => ({ do: "replaceSelection", slice: generator.sliceJson(doc) })],
      [
        2,
        () => ({
          do: "replaceSelectionWith",
          node: generator.node(random.pick(generator.types), random.int(2)).toJSON(),
          inherit: random.chance(0.8),
        }),
      ],
      [2, () => ({ do: "deleteSelection" })],
      [2, () => ({ do: "step", step: generator.step(doc) })],
      [1, () => ({ do: "replaceRange", ...range, slice: generator.sliceJson(doc) })],
      [1.5, () => ({ do: "deleteRange", ...range })],
      [1, () => ({ do: "split", pos: range.from })],
      [
        1,
        () => {
          const type = random.pick(generator.types);
          return { do: "setBlockType", ...range, type: type.name, attrs: generator.attrs(type) };
        },
      ],
      [1, () => ({ do: "setStoredMarks", marks: random.chance(0.3) ? null : this.marks() })],
      [1, () => ({ do: "ensureMarks", marks: this.marks() })],
      [1, () => ({ do: "addStoredMark", mark: mark() })],
      [1, () => ({ do: "removeStoredMark", mark: mark(), byType: random.chance(0.5) })],
      [1.5, () => ({ do: "look" })],
      [0.5, () => ({ do: "scroll" })],
      [0.5, () => ({ do: "time", time: random.pick([0, 900, 1200, 5000, 6000]) })],
      [2, () => this.meta()],
      [1, () => ({ do: "closeHistory" })],
    ])();
  }

  meta(): Part {
    const { random } = this;
    const [key, value] = random.pick<() => [string, Json]>([
      () => ["addToHistory", random.chance(0.2)],
      () => ["append", { text: random.pick(["A", "bc", ""]), quiet: random.chance(0.4) }],
      () => ["refuse", random.chance(0.7)],
      () => ["composition", random.pick([1, 2, 2, null])],
      () => ["skipTrailing", true],
    ])();
    return { do: "meta", key, value };
  }

  op(state: EditorState): Op {
    const { random, generator } = this;
    generator.refill();
    const { doc } = state;
    const { size } = doc.content;
    if (prosemirror.history.redoDepth(state) && random.chance(0.35))
      return { op: "command", name: "redo" };
    if (this.onlyLists && random.chance(0.8)) return this.listOp(doc);
    return random.weighted<() => Op>([
      [
        12,
        () => ({
          op: "tr",
          parts: [
            { do: "insertText", text: generator.text() },
            ...(random.chance(0.2) ? [this.meta()] : []),
          ],
        }),
      ],
      [28, () => this.command()],
      [9, () => ({ op: "tr", parts: [{ do: "select", selection: this.selection(doc) }] })],
      [
        12,
        () => ({
          op: "tr",
          parts: Array.from({ length: 1 + random.int(4) }, (_, i) => this.part(doc, i === 0)),
        }),
      ],
      [5, () => ({ op: "clock", by: random.pick([1, 90, 100, 499, 500, 501, 1000, 2000, -300]) })],
      [7, () => ({ op: "remote", step: generator.step(doc) })],
      [2.5, () => ({ op: "rebase", count: 1 + random.int(3), step: generator.step(doc) })],
      [3, () => ({ op: "bookmark", selection: this.selection(doc), step: generator.step(doc) })],
      [
        2,
        () => ({
          op: "find",
          anchor: random.int(size + 1),
          head: random.int(size + 1),
          bias: random.pick([0, 1, -1]),
        }),
      ],
      [0.7, () => ({ op: "json" })],
      // Enough events for the oldest to go.
      [0.6, () => ({ op: "burst", times: 15 + random.int(15), text: "ab" })],
      [0.4, () => ({ op: "reconfigure", history: random.chance(0.6) ? { depth: 5 } : null })],
      [
        5,
        () => ({
          op: "repeat",
          name: random.pick(["undo", "undo", "redo", "joinBackward", "joinForward"]),
          times: 1 + random.int(random.chance(0.2) ? 40 : 8),
        }),
      ],
    ])();
  }
}
