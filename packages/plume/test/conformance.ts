// Runs conformance scripts (`conformance-scripts.ts`) through a Session and the reference
// view and records, for each step, what the person did at the adapter's level and what the view
// holds after it. `bun run conformance` writes the result to `conformance/`; `README.md` there
// says how an adapter replays it.
import type { Node as PMNode, Schema } from "prosemirror-model";
import type { Step as PMStep } from "prosemirror-transform";

import { htmlClipboard } from "../src/html/index";
import { loadDefinition, Session, standardDefinition, standardSchema } from "../src/index";
import type {
  Behaviour,
  Block,
  DecorationInput,
  FindRequest,
  LoadOptions,
  Point,
  Preset,
  SelectionRange,
  Update,
} from "../src/index";
import { parse } from "./markdown";
import { twinsIn } from "./twins";
import { ReferenceView } from "./view";

// A block by its index in the view (negative from the end) and an offset in it (negative from
// its end: -1 is after the last character).
export type At = [block: number, offset: number];

export type AuthoredStep =
  // Each code point typed at the selection, natively.
  | { type: string }
  | { compose: string }
  // What an input method shows, one text after the other in place of the one before: the last is
  // what it commits, unless the composition goes on in a later `composing` or `compose` step.
  | { compose: string[] }
  | { composing: string[] }
  // The person does nothing for so many milliseconds.
  | { wait: number }
  // Text the view replaces by itself (an autocorrection), leaving its caret at `caret`.
  | { replace: [At, At]; text: string; caret: At }
  // Return, Shift-Return, Backspace and Delete as the intents a view sends for them.
  | { key: string; times?: number }
  | { command: string; args?: unknown }
  | { select: At; to?: At; blocks?: true }
  | { paste: string }
  // ProseMirror content on the clipboard, and its text when that is not empty.
  | { fragment: unknown; text?: string }
  | { html: string; text: string }
  // A tap on the block at `at`, or on its container `container` deep (0 outermost).
  | { event: string; at: number; container?: number; offset?: number; payload?: unknown }
  // `undoable: false`: the person's undo leaves it alone (`TransactOptions`).
  | { remote: (doc: PMNode) => PMStep[]; undoable?: false }
  | {
      decorate: string;
      decorations: DecorationInput[] | ((doc: PMNode, view: ReferenceView) => DecorationInput[]);
    }
  | { find: FindRequest };

// What a recording's `preset` asks for besides Mac keys.
export type PresetChoice = { tables?: "grid" } & Record<string, unknown>;

// The schemas a set of recordings is on, by the name in their files: each with the preset a harness
// runs on it, HTML on the pasteboard included, and how its scripts write documents.
export type Suite = Record<
  string,
  {
    schema: Schema;
    // `trace`: `LoadOptions.trace`.
    preset: (choice: PresetChoice, trace?: LoadOptions["trace"]) => Preset;
    // What `preset` loads, for reporting what recordings cover of it.
    definition: (choice: PresetChoice) => Behaviour;
    parse: (text: string) => PMNode;
    // What every one of its recordings asks of the preset.
    choice?: PresetChoice;
  }
>;

// What the page is opened with besides its document (`HostConfig`).
export type OpenOptions = { placeholder?: string };

export type AuthoredScript = {
  name: string;
  schema: string;
  tables?: "grid";
  open?: OpenOptions;
  // Markdown, or the document's blocks as JSON where Markdown has no such content.
  doc: string | object[];
  steps: AuthoredStep[];
  // Why plume-web, running the preset inside prosemirror-view, does not agree yet.
  differs?: string;
  // What of the input itself is a guess: nobody has seen a keyboard or a browser send it so.
  assumed?: string;
};

export type ConformanceStep =
  | { do: "type"; text: string }
  | { do: "compose"; text: string }
  | { do: "compose"; texts: string[]; open?: true }
  | { do: "wait"; ms: number }
  | { do: "replace"; from: Point; to: Point; text: string; selection: SelectionRange }
  | { do: "intent"; intent: Record<string, unknown>; times?: number }
  | { do: "remote"; steps: unknown[]; undoable?: false }
  | { do: "decorate"; group: string; decorations: DecorationInput[] }
  | { do: "decorate"; group: "find"; find: FindRequest };

export type Expected = {
  // A block the same as in the expectation before is its id alone.
  blocks: (Block | string)[];
  selection: unknown;
  format: { marks: string[]; block: unknown };
  handled: boolean;
  requests: unknown[];
  composing: unknown;
  ruled: string | null;
  // Only while a find is open.
  find?: unknown;
};

export type ConformanceScript = {
  name: string;
  schema: string;
  preset: PresetChoice;
  open?: OpenOptions;
  differs?: string;
  assumed?: string;
  doc: unknown;
  start: Omit<Expected, "handled" | "requests" | "ruled">;
  steps: (ConformanceStep & { expect: Expected })[];
};

// The standard definition, loaded from the document as another engine would read it.
export const STANDARD: Suite = {
  standard: {
    schema: standardSchema,
    preset: ({ tables }, trace) => {
      const document = JSON.stringify(standardDefinition(standardSchema, tables));
      const definition = JSON.parse(document) as ReturnType<typeof standardDefinition>;
      const { preset } = loadDefinition(definition, { schema: standardSchema, mac: true, trace });
      return { ...preset, ...htmlClipboard(standardSchema, definition) };
    },
    definition: ({ tables }) => standardDefinition(standardSchema, tables),
    parse: (text) => parse(text, standardSchema).doc,
  },
};

function suited(suite: Suite, name: string) {
  const found = suite[name];
  if (!found) throw new Error(`conformance: no schema "${name}" here`);
  return found;
}

// The session a harness opens for a script: the schema's preset with the script's options.
export function sessionFor(
  suite: Suite,
  script: Pick<ConformanceScript, "schema" | "preset" | "open">,
  doc: unknown,
) {
  const { schema, preset } = suited(suite, script.schema);
  return new Session({ ...preset(script.preset), ...script.open, schema, doc, mac: true });
}

// Keys become k1, k2, … in the order a view first holds them: each block's containers,
// outermost first, then the block, block by block.
export class Ordinals {
  private ids = new Map<string, string>();

  learn(blocks: readonly Block[]) {
    for (const block of blocks) {
      for (const container of block.containers) this.id(container.key);
      this.id(block.key);
    }
  }

  private id(key: string) {
    let id = this.ids.get(key);
    if (!id) this.ids.set(key, (id = `k${this.ids.size + 1}`));
    return id;
  }

  // The key an ordinal stands for.
  key(id: string): string {
    for (const [key, ordinal] of this.ids) if (ordinal === id) return key;
    throw new Error(`conformance: no key for ${id}`);
  }

  of(key: string): string {
    const id = this.ids.get(key);
    if (!id) throw new Error(`conformance: key ${key} was never shown`);
    return id;
  }

  point(point: Point): Point {
    return { block: this.of(point.block), offset: point.offset };
  }

  blocks(blocks: readonly Block[]): Block[] {
    return blocks.map((block) => ({
      ...block,
      key: this.of(block.key),
      containers: block.containers.map((container) => ({
        ...container,
        key: this.of(container.key),
      })),
    }));
  }

  selection(selection: Update["selection"]) {
    if (!selection) return null;
    return { ...selection, anchor: this.point(selection.anchor), head: this.point(selection.head) };
  }

  composing(composing: Update["composing"]) {
    return composing ? { ...composing, block: this.of(composing.block) } : null;
  }

  find(find: Update["find"]) {
    return find && { ...find, at: this.selection(find.at) };
  }

  intent(intent: Record<string, unknown>): Record<string, unknown> {
    const out = { ...intent };
    for (const name of ["from", "to", "anchor", "head"]) {
      if (out[name]) out[name] = this.point(out[name] as Point);
    }
    if (intent.type === "event" || (intent.type === "command" && intent.block)) {
      const field = intent.type === "event" ? "key" : "block";
      out[field] = this.of(intent[field] as string);
    }
    return out;
  }
}

const codePoints = (text: string) => [...text];

function resolve(view: ReferenceView, [index, offset]: At): Point {
  const block = view.blocks.at(index)!;
  return { block: block.key, offset: offset < 0 ? block.text.length + 1 + offset : offset };
}

// The clock while recording: only `wait` steps move it, so undo's steps are the same on a slow
// machine.
let clock = 0;

export function record(suite: Suite, script: AuthoredScript): ConformanceScript {
  const { now } = Date;
  clock = Date.UTC(2026, 0, 1);
  Date.now = () => clock;
  try {
    return recordNow(suite, script);
  } finally {
    Date.now = now;
  }
}

function recordNow(suite: Suite, script: AuthoredScript): ConformanceScript {
  const { schema, parse: read, choice } = suited(suite, script.schema);
  const doc = schema.nodeFromJSON(
    typeof script.doc === "string"
      ? read(script.doc).toJSON()
      : { type: "doc", content: script.doc },
  );
  doc.check();
  const preset: ConformanceScript["preset"] = {
    ...(script.tables ? { tables: script.tables } : {}),
    ...choice,
  };
  const open = script.open ? { open: script.open } : {};
  const session = sessionFor(suite, { schema: script.schema, preset, ...open }, doc);
  const view = new ReferenceView(session);
  const ids = new Ordinals();
  ids.learn(view.blocks);
  const snapshot = session.snapshot();
  let shown = new Map<string, string>();
  // The view's blocks, each written out only when it differs from the last expectation's.
  const blocksNow = () => {
    const next = new Map<string, string>();
    const out = ids.blocks(view.blocks).map((block) => {
      const json = JSON.stringify(block);
      next.set(block.key, json);
      return shown.get(block.key) === json ? block.key : block;
    });
    shown = next;
    return out;
  };
  const out: ConformanceScript = {
    name: script.name,
    schema: script.schema,
    preset,
    ...open,
    ...(script.differs ? { differs: script.differs } : {}),
    ...(script.assumed ? { assumed: script.assumed } : {}),
    doc: doc.toJSON(),
    start: {
      blocks: blocksNow(),
      selection: ids.selection(view.selection),
      format: { marks: snapshot.format.marks, block: snapshot.format.block },
      composing: null,
    },
    steps: [],
  };

  for (const authored of script.steps) {
    const requested = view.requests.length;
    const updates: Update[] = [];
    const stop = session.subscribe((update) => updates.push(update));
    const send = (intent: Record<string, unknown>) =>
      updates.push(view.send(intent as Parameters<ReferenceView["send"]>[0]));
    let step: ConformanceStep;
    // What the view does with typed text: inside one text block it changes its own text and
    // reports it; otherwise (blocks or cells selected, a range across blocks) it asks.
    const edit = (text: string, composing: boolean) => {
      const { anchor, head } = view.selection!;
      const inside =
        anchor.block === head.block &&
        view.block(head.block).kind === "text" &&
        !view.selection!.blocks &&
        !view.selection!.cells;
      if (inside) {
        const [from, to] = anchor.offset <= head.offset ? [anchor, head] : [head, anchor];
        updates.push(view.type(text, from, to, composing));
      } else send({ type: "edit", from: anchor, to: head, text, applied: false, composing });
    };
    if ("replace" in authored) {
      const from = resolve(view, authored.replace[0]);
      const to = resolve(view, authored.replace[1]);
      // Not `resolve`: the caret is in the text as the view has it afterwards.
      const caret = { block: view.blocks.at(authored.caret[0])!.key, offset: authored.caret[1] };
      const selection = { anchor: caret, head: caret };
      step = {
        do: "replace",
        from: ids.point(from),
        to: ids.point(to),
        text: authored.text,
        selection: { anchor: ids.point(caret), head: ids.point(caret) },
      };
      updates.push(view.type(authored.text, from, to, false, selection));
    } else if ("type" in authored) {
      step = { do: "type", text: authored.type };
      for (const char of codePoints(authored.type)) edit(char, false);
    } else if ("compose" in authored && typeof authored.compose === "string") {
      step = { do: "compose", text: authored.compose };
      for (const char of codePoints(authored.compose)) edit(char, true);
      if (view.last!.handled) send({ type: "compositionEnd" });
    } else if ("compose" in authored || "composing" in authored) {
      const open = "composing" in authored;
      const texts = open ? authored.composing : (authored.compose as string[]);
      step = { do: "compose", texts, ...(open ? { open } : {}) };
      for (const text of texts) {
        const range = view.last?.composing;
        if (range) {
          const { block, from, to } = range;
          updates.push(view.type(text, { block, offset: from }, { block, offset: to }, true));
        } else edit(text, true);
      }
      // One the engine refused is over already.
      if (!open && view.last!.handled) send({ type: "compositionEnd" });
    } else if ("wait" in authored) {
      step = { do: "wait", ms: authored.wait };
      clock += authored.wait;
    } else if ("remote" in authored) {
      const steps = authored.remote(session.state.doc);
      const tr = session.state.tr;
      for (const made of steps) tr.step(made);
      const { undoable } = authored;
      session.transact(undoable === false ? tr.setMeta("addToHistory", false) : tr);
      const json = steps.map((made) => made.toJSON() as unknown);
      step = { do: "remote", steps: json, ...(undoable === false ? { undoable } : {}) };
    } else if ("find" in authored) {
      session.find(authored.find);
      step = { do: "decorate", group: "find", find: authored.find };
    } else if ("decorate" in authored) {
      const decorations =
        typeof authored.decorations === "function"
          ? authored.decorations(session.state.doc, view)
          : authored.decorations;
      session.setDecorations(authored.decorate, decorations);
      step = {
        do: "decorate",
        group: authored.decorate,
        decorations: decorations.map((made) =>
          "anchor" in made
            ? { ...made, anchor: ids.point(made.anchor), head: ids.point(made.head) }
            : made,
        ),
      };
    } else {
      const intent = intentOf(authored, view);
      const times = ("key" in authored && authored.times) || 1;
      step = { do: "intent", intent: ids.intent(intent), ...(times > 1 ? { times } : {}) };
      for (let time = 0; time < times; time++) send(intent);
    }
    stop();
    const twins = twinsIn(session.state.doc);
    if (twins.length)
      throw new Error(
        `"${script.name}", ${JSON.stringify(authored)}: one node twice: ${twins.join()}`,
      );
    ids.learn(view.blocks);
    const last = updates[updates.length - 1] ?? view.last!;
    out.steps.push({
      ...step,
      expect: {
        blocks: blocksNow(),
        selection: ids.selection(view.selection),
        format: { marks: last.format.marks, block: last.format.block },
        handled: last.handled,
        requests: view.requests.slice(requested),
        composing: ids.composing(last.composing),
        ruled: last.ruled,
        ...(last.find ? { find: ids.find(last.find) } : {}),
      },
    });
  }
  view.destroy();
  return out;
}

function intentOf(step: AuthoredStep, view: ReferenceView): Record<string, unknown> {
  if ("key" in step) {
    const { key } = step;
    if (key === "Enter") return { type: "split" };
    if (key === "Shift-Enter") return { type: "lineBreak" };
    if (key === "Backspace" || key === "Delete") {
      const direction = key === "Backspace" ? "backward" : "forward";
      return { type: "delete", direction, unit: "character" };
    }
    return { type: "key", key };
  }
  if ("command" in step) {
    return step.args === undefined
      ? { type: "command", name: step.command }
      : { type: "command", name: step.command, args: step.args };
  }
  if ("select" in step) {
    const anchor = resolve(view, step.select);
    const head = step.to ? resolve(view, step.to) : anchor;
    return step.blocks
      ? { type: "select", anchor, head, blocks: true }
      : { type: "select", anchor, head };
  }
  if ("paste" in step) return { type: "paste", text: step.paste };
  if ("fragment" in step) {
    const { fragment, text } = step;
    return { type: "paste", fragment, ...(text ? { text } : {}) };
  }
  if ("html" in step) return { type: "paste", text: step.text, html: step.html };
  if ("event" in step) {
    const block = view.blocks.at(step.at)!;
    const key = step.container === undefined ? block.key : block.containers[step.container]!.key;
    return {
      type: "event",
      key,
      name: step.event,
      ...(step.offset === undefined ? {} : { offset: step.offset }),
      ...(step.payload === undefined ? {} : { payload: step.payload }),
    };
  }
  throw new Error(`conformance: no intent for ${JSON.stringify(step)}`);
}

// File names from script names: lower case, words joined by dashes.
export function fileName(script: Pick<ConformanceScript, "name" | "schema">) {
  const slug = script.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 70)
    .replace(/-$/, "");
  return `${script.schema}--${slug}.json`;
}
