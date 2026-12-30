// The operations on an editor's state: transactions, commands, undo and changes from elsewhere,
// with a clock of the case's own. `crates/plume-ffi/src/session.rs` has the same ones.
import type { Attrs, Mark, Node, NodeType, Schema, Slice } from "prosemirror-model";
import type { Command, EditorState, Plugin, Selection, Transaction } from "prosemirror-state";
import type { Step } from "prosemirror-transform";

import { failure, mapJson, marksJson, shared, sliceJson } from "./runner";
import type { Json, Modules, Op } from "./runner";

export type SessionSetup = {
  time: number;
  history: { depth?: number; newGroupDelay?: number } | null;
  // Of `trailing`, `append`, `refuse` and `preserve`.
  plugins: string[];
  selection?: Json;
  storedMarks?: Json[];
};

type Result = unknown;
type Logged = { step: Step; inverted: Step };

const clock = globalThis as unknown as { plumeNow?: () => number };

export class Session {
  state: EditorState;
  time: number;
  // The steps so far, to rebase the last of them.
  log: Logged[] = [];

  constructor(
    readonly modules: Modules,
    readonly schema: Schema,
    doc: Json,
    setup: SessionSetup,
  ) {
    this.time = setup.time;
    clock.plumeNow = () => this.time;
    const node = modules.model.Node.fromJSON(schema, doc);
    const { history } = modules.history;
    this.state = modules.state.EditorState.create({
      doc: node,
      selection: setup.selection ? this.selection(node, setup.selection) : undefined,
      storedMarks: setup.storedMarks && this.marks(setup.storedMarks),
      plugins: [
        ...(setup.history ? [history(setup.history)] : []),
        ...setup.plugins.map((name) => plugins[name]!(modules, schema)),
      ],
    });
  }

  selection(doc: Node, json: Json): Selection {
    return this.modules.state.Selection.fromJSON(doc, json);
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

  slice(json: Json): Slice {
    return this.modules.model.Slice.fromJSON(this.schema, json);
  }

  step(json: Json): Step {
    return this.modules.transform.Step.fromJSON(this.schema, json);
  }

  type(name: string): NodeType {
    return (this.schema as unknown as { nodeType(name: string): NodeType }).nodeType(name);
  }

  run(op: Op): Result {
    clock.plumeNow = () => this.time;
    const before = this.state;
    const applied: Transaction[] = [];
    let result: Result;
    try {
      const handler = handlers[op.op];
      if (!handler) throw new Error(`No operation ${op.op}`);
      result = handler(this, op, (tr) => {
        const { state, transactions } = this.state.applyTransaction(tr);
        this.state = state;
        applied.push(...transactions);
        for (const { steps, docs } of transactions)
          steps.forEach((step, i) => this.log.push({ step, inverted: step.invert(docs[i]!) }));
      });
    } catch (error) {
      result = failure(this.modules, error);
    }
    const { undoDepth, redoDepth } = this.modules.history;
    const { state } = this;
    const same = state.doc === before.doc;
    return {
      result: result ?? null,
      transactions: applied.map(transactionJson),
      doc: same ? "same" : state.doc.toJSON(),
      shared: same ? "same" : shared(before.doc, state.doc),
      selection: selectionJson(state.selection),
      storedMarks: state.storedMarks && marksJson(state.storedMarks),
      history: [undoDepth(state), redoDepth(state)],
      scrolled: (state as unknown as { scrollToSelection: number }).scrollToSelection,
    };
  }
}

type Dispatch = (tr: Transaction) => void;

function transactionJson(tr: Transaction) {
  return {
    steps: tr.steps.map((step) => step.toJSON()),
    maps: tr.steps.map((step) => mapJson(step.getMap())),
    mapped: [0, 1, 2, 5, 9].map((pos) => [tr.mapping.map(pos, -1), tr.mapping.map(pos, 1)]),
    selection: selectionJson(tr.selection),
    storedMarks: tr.storedMarks && marksJson(tr.storedMarks),
    set: [tr.selectionSet, tr.storedMarksSet, tr.scrolledIntoView, tr.isGeneric, tr.docChanged],
    time: tr.time,
    appended: tr.getMeta("appendedTransaction") !== undefined,
  };
}

function selectionJson(selection: Selection) {
  const { from, to, empty, visible, ranges } = selection;
  const { $cursor } = selection as Selection & { $cursor?: unknown };
  return [selection.toJSON(), selection.anchor, selection.head, from, to, empty, visible]
    .concat([ranges.length, !!$cursor])
    .map((part) => part as unknown);
}

const plugins: { [name: string]: (modules: Modules, schema: Schema) => Plugin } = {
  // As Plume keeps a line below the last block (`trailingParagraph`).
  trailing({ state: { Plugin, PluginKey } }, schema) {
    const type = schema.topNodeType.contentMatch.defaultType;
    const wanted = (doc: Node) => !!type && doc.lastChild?.type !== type;
    const key = new PluginKey<boolean>("trailing");
    return new Plugin<boolean>({
      key,
      state: {
        init: (_, state) => wanted(state.doc),
        apply: (tr, value) => (tr.docChanged ? wanted(tr.doc) : value),
      },
      appendTransaction(transactions, _, state) {
        if (transactions.some((tr) => tr.getMeta("skipTrailing"))) return null;
        if (!key.getState(state)) return null;
        // Only where it fits: a schema whose documents cannot end in it would go on for ever.
        const { size } = state.doc.content;
        const tr = state.tr.insert(size, type!.createAndFill()!);
        return wanted(tr.doc) ? null : tr;
      },
    });
  },
  append: ({ state: { Plugin } }) =>
    new Plugin({
      appendTransaction(transactions, _, state) {
        const asked = transactions.find((tr) => tr.getMeta("append"));
        if (!asked) return null;
        const { text, quiet } = asked.getMeta("append") as { text: string; quiet: boolean };
        const tr = state.tr.insertText(text);
        return quiet ? tr.setMeta("addToHistory", false) : tr;
      },
    }),
  refuse: ({ state: { Plugin } }) =>
    new Plugin({ filterTransaction: (tr) => !tr.getMeta("refuse") }),
  preserve: ({ state: { Plugin } }) => new Plugin({ historyPreserveItems: true }),
};

// oxlint-disable-next-line typescript/no-explicit-any
export type Part = { do: string; [argument: string]: any };

// One thing done to a transaction that is not dispatched yet.
function act(session: Session, tr: Transaction, part: Part) {
  const { modules, schema } = session;
  switch (part.do) {
    case "select":
      return tr.setSelection(session.selection(tr.doc, part.selection));
    case "insertText":
      return part.from === undefined
        ? tr.insertText(part.text)
        : tr.insertText(part.text, part.from, part.to);
    case "replaceSelection":
      return tr.replaceSelection(session.slice(part.slice));
    case "replaceSelectionWith":
      return tr.replaceSelectionWith(session.node(part.node), part.inherit);
    case "deleteSelection":
      return tr.deleteSelection();
    case "step":
      return tr.step(session.step(part.step));
    case "replaceRange":
      return tr.replaceRange(part.from, part.to, session.slice(part.slice));
    case "deleteRange":
      return tr.deleteRange(part.from, part.to);
    case "split":
      return tr.split(part.pos);
    case "setBlockType":
      return tr.setBlockType(part.from, part.to, session.type(part.type), part.attrs);
    case "setStoredMarks":
      return tr.setStoredMarks(part.marks && session.marks(part.marks));
    case "ensureMarks":
      return tr.ensureMarks(session.marks(part.marks));
    case "addStoredMark":
      return tr.addStoredMark(session.mark(part.mark));
    case "removeStoredMark": {
      const mark = session.mark(part.mark);
      return tr.removeStoredMark(part.byType ? mark.type : mark);
    }
    case "look":
      return tr.selection;
    case "scroll":
      return tr.scrollIntoView();
    case "time":
      return tr.setTime(part.time);
    case "meta":
      return tr.setMeta(part.key, part.value);
    case "closeHistory":
      return modules.history.closeHistory(tr);
    default:
      throw new Error(`Nothing to do for ${part.do} in ${schema.topNodeType.name}`);
  }
}

function command(session: Session, op: Op): Command {
  const { modules } = session;
  const { commands, history, lists } = modules;
  const type = () => session.type(op.type);
  const items = () => (op.items as string[]).map((name) => session.type(name));
  const itemType = () => (op.items.length === 1 ? items()[0]! : items());
  const attrs = op.attrs as Attrs | null;
  switch (op.name) {
    case "wrapIn":
      return commands.wrapIn(type(), attrs);
    case "setBlockType":
      return commands.setBlockType(type(), attrs);
    case "toggleMark": {
      const mark = session.mark(op.mark);
      return commands.toggleMark(mark.type, mark.attrs, op.options);
    }
    case "splitBlockAs":
      return commands.splitBlockAs((node, atEnd, $from) => {
        if (op.always || atEnd) return { type: type(), attrs: attrs ?? undefined };
        return $from.parentOffset % 2 ? { type: node.type } : null;
      });
    case "wrapInList":
      return lists.wrapInList(type(), attrs);
    case "splitListItem":
      return lists.splitListItem(itemType(), attrs ?? undefined);
    case "splitListItemKeepMarks":
      return lists.splitListItemKeepMarks(itemType(), attrs ?? undefined);
    case "liftListItem":
      return lists.liftListItem(itemType());
    case "sinkListItem":
      return lists.sinkListItem(itemType());
    case "autoJoin":
      return commands.autoJoin(command(session, op.inner), op.joinable);
    case "chain":
      return commands.chainCommands(...(op.inner as Op[]).map((inner) => command(session, inner)));
    case "undo":
    case "redo":
    case "undoNoScroll":
    case "redoNoScroll":
      return history[op.name as "undo"];
    default:
      return commands[op.name as "deleteSelection"];
  }
}

const handlers: { [op: string]: (session: Session, op: Op, dispatch: Dispatch) => Result } = {
  clock(session, op) {
    session.time += op.by;
  },
  tr(session, op, dispatch) {
    const { tr } = session.state;
    for (const part of op.parts as Part[]) act(session, tr, part);
    dispatch(tr);
  },
  command(session, op, dispatch) {
    const run = command(session, op);
    const asked = run(session.state);
    return [asked, run(session.state, dispatch)];
  },
  // What a person does with a held key: until it does nothing more.
  repeat(session, op, dispatch) {
    const run = command(session, op);
    const docs = [];
    for (let i = 0; i < op.times && run(session.state, dispatch); i++)
      docs.push([session.state.doc.toJSON(), session.state.selection.toJSON()]);
    return docs;
  },
  // Typing with an undo step for every time.
  burst(session, op, dispatch) {
    const { closeHistory } = session.modules.history;
    for (let i = 0; i < op.times; i++) dispatch(closeHistory(session.state.tr.insertText(op.text)));
  },
  // Someone else's step, as a host passes it on: no undo step.
  remote(session, op, dispatch) {
    const tr = session.state.tr.setMeta("addToHistory", false);
    const { failed } = tr.maybeStep(session.step(op.step));
    dispatch(tr);
    return failed;
  },
  // The last steps of one's own put after someone else's, as prosemirror-collab does it.
  rebase(session, op, dispatch) {
    const { tr } = session.state;
    const count = Math.min(op.count, session.log.length);
    const own = session.log.slice(session.log.length - count);
    for (let i = count - 1; i >= 0; i--) tr.step(own[i]!.inverted);
    tr.maybeStep(session.step(op.step));
    let mapFrom = count;
    for (const { step } of own) {
      const mapped = step.map(tr.mapping.slice(mapFrom));
      mapFrom--;
      if (mapped && !tr.maybeStep(mapped).failed)
        (tr.mapping as unknown as { setMirror(a: number, b: number): void }).setMirror(
          mapFrom,
          tr.steps.length - 1,
        );
    }
    dispatch(tr.setMeta("rebased", count).setMeta("addToHistory", false));
    session.log = [];
    return null;
  },
  // A selection and its bookmark over a change that is not applied.
  bookmark(session, op) {
    const { doc } = session.state;
    const selection = session.selection(doc, op.selection);
    const step = session.step(op.step);
    const after = step.apply(doc).doc;
    if (!after) return null;
    const { json, attempt } = tools(session);
    return [
      attempt(() => json(selection.map(after, step.getMap()))),
      attempt(() => json(selection.getBookmark().map(step.getMap()).resolve(after))),
      attempt(() => json(selection.getBookmark().resolve(doc))),
      attempt(() => sliceJson(selection.content())),
      selection.eq(session.state.selection),
    ];
  },
  find(session, op) {
    const { Selection: Base, TextSelection } = session.modules.state;
    const { doc } = session.state;
    const { json, attempt } = tools(session);
    const [$a, $b] = [doc.resolve(op.anchor), doc.resolve(op.head)];
    const found = (dir: number, text: boolean) => {
      const selection = Base.findFrom($a, dir, text);
      return selection && json(selection);
    };
    return [
      json(Base.near($a, op.bias || 1)),
      found(1, false),
      found(-1, false),
      found(1, true),
      found(-1, true),
      attempt(() => json(TextSelection.between($a, $b, op.bias || undefined))),
      json(Base.atStart(doc)),
      json(Base.atEnd(doc)),
    ];
  },
  json({ modules, schema, state }) {
    const json = state.toJSON() as Json;
    const again = modules.state.EditorState.fromJSON({ schema }, JSON.parse(JSON.stringify(json)));
    return [json, again.doc.eq(state.doc), again.selection.eq(state.selection)];
  },
  // Drops the history, or gives it back empty.
  reconfigure(session, op) {
    const { history } = session.modules.history;
    const others = session.state.plugins.filter((plugin) => !("config" in plugin.spec));
    session.state = session.state.reconfigure({
      plugins: op.history ? [history(op.history), ...others] : others,
    });
  },
};

function tools({ modules }: Session) {
  return {
    json: (selection: Selection): unknown => selection.toJSON(),
    attempt: (make: () => unknown) => {
      try {
        return make();
      } catch (error) {
        return failure(modules, error);
      }
    },
  };
}
