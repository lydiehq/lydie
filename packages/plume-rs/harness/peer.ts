// Someone else on a shared page: a document of their own with the web editor's real binding on it, and
// what is under way between them and the engine.
import type { Node, Schema } from "prosemirror-model";
import type { EditorState, Plugin, PluginView, Transaction } from "prosemirror-state";
import type * as Yjs from "yjs";

import { anyJson, attributeValue } from "./attributes";
import type { PlumeCase, PlumeReference } from "./intents";
import type { Plume } from "./plume";
import { Random } from "./random";
import type { Json } from "./runner";
import type { SharedModules } from "./shared-modules";
import { commentSteps, randomSteps, wholePlace } from "./steps";

export type PeerEdit = "steps" | "type" | "undo" | "redo" | "raw" | "wild" | "old" | FarEdit;

// By someone whose change comes here before the web editor has seen it: that takes out what it has no place for, and
// the two would come as one.
type FarEdit =
  | "empty"
  | "fill"
  | "move"
  | "swap"
  | "stray text"
  | "stray block"
  | "odd"
  | "seam"
  | "join"
  | "tidy";
const FAR: readonly PeerEdit[] = [
  "empty",
  "fill",
  "move",
  "swap",
  "stray text",
  "stray block",
  "odd",
  "seam",
  "join",
  "tidy",
];

export const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
export const decode = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

// `@tiptap/y-tiptap`'s plugins without a DOM, as `packages/plume-yjs/test/tiptap.ts` drives them.
export class WebEditor {
  state: EditorState;
  readonly isDestroyed = false;
  private views: PluginView[] = [];

  constructor(
    private plume: Plume,
    schema: Schema,
    readonly doc: Yjs.Doc,
    // As apps up to v2.0.0-alpha.14: what does not fit is deleted for everyone.
    private readonly old = true,
  ) {
    const { web, guard } = plume.shared!;
    const fragment = doc.getXmlFragment("default");
    const plugins = old
      ? [web.ySyncPlugin(fragment), web.yUndoPlugin()]
      : [
          guard.keepingContent() as never,
          web.ySyncPlugin(fragment, { onInvalidContent() {} }),
          web.yUndoPlugin(),
          guard.tellingFit(undefined) as never,
        ];
    this.state = plume.state.EditorState.create({ schema, plugins });
    for (const plugin of this.state.plugins as Plugin[]) {
      const view = plugin.spec.view?.(this as never);
      if (view) this.views.push(view);
    }
  }

  // Whether the page does not fit, and is not to be edited.
  get locked(): boolean {
    const { ySyncPluginKey } = this.plume.shared!.web;
    const binding = ySyncPluginKey.getState(this.state as never)?.binding;
    return !this.old && Boolean((binding as { invalidContentError?: Error }).invalidContentError);
  }

  hasFocus() {
    return false;
  }

  dispatch = (tr: Transaction) => {
    const previous = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this as never, previous);
    this.writeEmptied(previous);
  };

  updateState(state: EditorState) {
    const previous = this.state;
    this.state = state;
    for (const view of this.views) view.update?.(this as never, previous);
  }

  // As the app's editor does (`packages/editor/src/extensions/collaboration.ts`), which y-tiptap leaves out.
  private writeEmptied(previous: EditorState) {
    const { ySyncPluginKey } = this.plume.shared!.web;
    const { doc } = this.state;
    const sync = ySyncPluginKey.getState(this.state as never);
    if (!sync || sync.isChangeOrigin || sync.type.length === 0 || doc.eq(previous.doc)) return;
    if (!doc.type.createAndFill()?.eq(doc)) return;
    sync.binding.mux(() => {
      sync.doc.transact((tr: Yjs.Transaction) => {
        tr.meta.set("addToHistory", sync.addToHistory);
        sync.binding._prosemirrorChanged(doc);
      }, ySyncPluginKey);
    });
  }

  // `whole`: typing is never in the middle of a character.
  edit(edit: PeerEdit, random: Random, whole = false) {
    const { state, plume } = this;
    if (this.locked) return;
    const { web, Y } = plume.shared!;
    if (edit === "undo" || edit === "redo") return void web[edit](state);
    if (edit === "old") return this.doc.transact(() => withoutDefaults(this.doc, state.schema, Y));
    if (edit === "raw" || edit === "wild") {
      this.doc.transact(() => rawEdit(this.doc, Y, random, edit === "wild"));
      return;
    }
    const { tr } = state;
    if (edit === "type") {
      const at: number[] = [];
      state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return;
        const place = pos + 1 + random.int(node.content.size + 1);
        at.push(whole ? wholePlace(state.doc, place) : place);
      });
      if (!at.length) return;
      tr.insertText(random.pick(["w", "web ", "é", "漢"]), random.pick(at));
    } else {
      const steps = [
        ...randomSteps(random, state.doc, plume.transform, whole),
        ...(random.chance(0.2) ? commentSteps(random, state.doc, whole) : []),
      ];
      for (const step of steps)
        try {
          tr.step(plume.transform.Step.fromJSON(state.schema, step) as never);
        } catch {
          // It did not fit after the others.
        }
    }
    // The comments are put where the others' steps have moved the text from.
    if (whole && /\\ud[89a-f]/.test(JSON.stringify(tr.doc.toJSON()))) return;
    this.dispatch(tr);
  }

  destroy() {
    for (const view of this.views) view.destroy?.();
  }
}

type Type = Yjs.XmlElement | Yjs.XmlText;

export type Stray = "text" | "block" | "none";

// Text beside blocks or a block nobody knows, on the page or in what holds blocks.
export function strayEdit(doc: Yjs.Doc, Y: SharedModules["Y"], stray: Stray, random: Random) {
  const page = doc.getXmlFragment("default");
  const elementsIn = (holder: Yjs.XmlFragment) =>
    (holder.toArray() as unknown[]).filter(
      (child): child is Yjs.XmlElement => child instanceof Y.XmlElement,
    );
  const holders: Yjs.XmlFragment[] = [page];
  for (const holder of holders)
    holders.push(...elementsIn(holder).filter((child) => elementsIn(child).length > 0));
  // A line may hold elements too: a break, a link to a page.
  const inline = /^(?:paragraph|heading|codeBlock)$/;
  const own = holders.filter(
    (each) => !(each instanceof Y.XmlElement && inline.test(each.nodeName)),
  );
  if (stray === "none") {
    for (const holder of own)
      for (let index = holder.length - 1; index >= 0; index--) {
        const child = holder.get(index);
        if (child instanceof Y.XmlText || (child as Yjs.XmlElement).nodeName === "kanban")
          holder.delete(index, 1);
      }
    return;
  }
  const holder = random.chance(0.4) ? page : random.pick(own);
  const made = stray === "text" ? new Y.XmlText("loose") : new Y.XmlElement("kanban");
  holder.insert(random.int(holder.length + 1), [made]);
}

// All that is in one of the page's containers goes.
function emptied(doc: Yjs.Doc, Y: SharedModules["Y"], random: Random) {
  const found: Yjs.XmlElement[] = [];
  const visit = (parent: Yjs.XmlFragment) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.get(0) instanceof Y.XmlElement) found.push(child);
      visit(child);
    }
  };
  visit(doc.getXmlFragment("default"));
  if (!found.length) return;
  const container = random.pick(found);
  container.delete(0, container.length);
}

const elementsOf = (holder: Yjs.XmlFragment, Y: SharedModules["Y"]) =>
  (holder.toArray() as Type[]).filter((child) => child instanceof Y.XmlElement);

// The page and all in it that holds blocks.
function holdersOf(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"]): Yjs.XmlFragment[] {
  const holders: Yjs.XmlFragment[] = [doc.getXmlFragment("default")];
  for (const holder of holders)
    for (const child of elementsOf(holder, Y)) {
      const type = schema.nodes[child.nodeName];
      if (type && !type.isLeaf && !type.inlineContent) holders.push(child);
    }
  return holders;
}

// A line in what holds nothing, with what the schema wants around it.
function filled(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"], random: Random) {
  const empty = holdersOf(doc, schema, Y).filter((holder) => holder.length === 0);
  if (!empty.length) return;
  let holder = random.pick(empty);
  let type = holder instanceof Y.XmlElement ? schema.nodes[holder.nodeName]! : schema.topNodeType;
  while (!type.inlineContent) {
    type = type.contentMatch.defaultType!;
    const made = new Y.XmlElement(type.name);
    holder.insert(0, [made]);
    holder = made;
  }
  holder.insert(0, [new Y.XmlText(random.pick(["", "a", "new"]))]);
}

function moved(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"], random: Random) {
  const several = holdersOf(doc, schema, Y).filter((holder) => holder.length > 1);
  if (!several.length) return;
  const holder = random.pick(several);
  const from = random.int(holder.length);
  const own = holder.get(from).clone();
  holder.delete(from, 1);
  holder.insert(random.int(holder.length + 1), [own as Yjs.XmlElement]);
}

const textsOf = (doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"]) =>
  holdersOf(doc, schema, Y)
    .flatMap((holder) => elementsOf(holder, Y))
    .map((line) => line.get(0))
    .filter((text) => text instanceof Y.XmlText);

// A text beside another, as two people leave who both write in an empty line.
function seamed(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"], random: Random) {
  const texts = textsOf(doc, schema, Y);
  if (texts.length)
    (random.pick(texts).parent as Yjs.XmlElement).insert(random.int(2), [new Y.XmlText("two")]);
}

// Where someone else's change makes one character of what is on both sides of a caret: `words`, the caret in them, and
// what goes and comes there, after TYPED where the person has typed that.
export const JOINED: readonly { words: string; caret: number; gone: number; put: string }[] = [
  // An accent, a colour of skin, and the sign that has a heart drawn as a picture.
  { words: "eb", caret: 1, gone: 0, put: "\u0301" },
  { words: "👍b", caret: 2, gone: 0, put: "🏽" },
  { words: "❤b", caret: 1, gone: 0, put: "\ufe0f" },
  // Two pictures in one, a flag and a syllable.
  { words: "👩💻", caret: 2, gone: 0, put: "\u200d" },
  { words: "🇩x🇰", caret: 2, gone: 1, put: "" },
  { words: "ᄒxᅡ", caret: 1, gone: 1, put: "" },
];
export const TYPED = "y";

function joined(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"]) {
  for (const text of textsOf(doc, schema, Y))
    for (const { words, caret, gone, put } of JOINED)
      for (const typed of ["", TYPED]) {
        const now = words.slice(0, caret) + typed + words.slice(caret);
        const start = text.toString().indexOf(now);
        if (start < 0) continue;
        const at = start + caret + typed.length;
        if (gone) text.delete(at, gone);
        if (put) text.insert(at, put);
        return;
      }
}

// Two lines change places as y-tiptap writes it: by the letters that differ, each in the line that was there.
function swapped(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"], random: Random) {
  const lines = textsOf(doc, schema, Y);
  if (lines.length < 2) return;
  const first = random.int(lines.length - 1);
  const [one, other] = [lines[first]!, lines[first + 1]!];
  const lettersOf = (text: Yjs.XmlText) =>
    (text.toDelta() as { insert: unknown }[])
      .map(({ insert }) => (typeof insert === "string" ? insert : ""))
      .join("");
  const [was, now] = [lettersOf(one), lettersOf(other)];
  // One has an object in it.
  if (one.length !== was.length || other.length !== now.length) return;
  for (const [text, old, words] of [
    [one, was, now],
    [other, now, was],
  ] as const) {
    const most = Math.min(old.length, words.length);
    let start = 0;
    while (start < most && old[start] === words[start]) start++;
    let end = 0;
    while (end < most - start && old.at(-1 - end) === words.at(-1 - end)) end++;
    text.delete(start, old.length - start - end);
    text.insert(start, words.slice(start, words.length - end));
  }
}

// The page as an app before the attributes that have a default left it.
function withoutDefaults(doc: Yjs.Doc, schema: Schema, Y: SharedModules["Y"]) {
  const visit = (parent: Yjs.XmlFragment) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const specs = schema.nodes[child.nodeName]?.spec.attrs ?? {};
      for (const [name, value] of Object.entries(child.getAttributes()))
        if (specs[name] && specs[name].default === value) child.removeAttribute(name);
      visit(child);
    }
  };
  visit(doc.getXmlFragment("default"));
}

// What another client may do to the page that no editor here would: `wild`, also what the schema has no
// place for.
function rawEdit(
  doc: Yjs.Doc,
  Y: SharedModules["Y"],
  random: Random,
  wild: boolean,
  onlyOdd = false,
) {
  const root = doc.getXmlFragment("default");
  const [elements, texts]: [Yjs.XmlFragment[], Yjs.XmlText[]] = [[root], []];
  const visit = (parent: Yjs.XmlFragment) => {
    for (const child of parent.toArray() as Type[])
      if (child instanceof Y.XmlText) texts.push(child);
      else {
        elements.push(child);
        visit(child);
      }
  };
  visit(root);
  const parent = random.pick(elements);
  const element = parent as Yjs.XmlElement;
  const text = texts.length ? random.pick(texts) : undefined;
  const paragraph = (own: string) => {
    const made = new Y.XmlElement("paragraph");
    made.insert(0, [new Y.XmlText(own)]);
    return made;
  };
  const place = () => random.int(parent.length + 1);
  const mark = () =>
    random.pick<{ [name: string]: Json }>([
      { bold: {} },
      { italic: {} },
      { bold: null as never },
      { link: { href: "https://a.b" } },
      ...(wild
        ? [{ "comment--AAAAAAAA": { id: "x", more: 1 } }, { nope: {} }, { bold: true }]
        : []),
    ]);
  const attributes = Object.keys(
    parent instanceof Y.XmlElement ? parent.getAttributes() : {},
  ).filter((name) => name !== "odd");
  const odd = () =>
    random.pick([
      () => parent.insert(place(), [new Y.XmlElement(random.pick(["kanban", "listItem"]))]),
      () => parent.insert(place(), [new Y.XmlText("loose")]),
      () => {
        const item = new Y.XmlElement("listItem");
        item.insert(0, [paragraph("an item")]);
        root.insert(random.int(root.length + 1), [item]);
      },
      () => {
        const at = text?.length ?? 0;
        text?.insert(at, "gone", { nope: {} });
        text?.delete(at, 4);
      },
      () => parent.insert(place(), [new Y.XmlElement("heading"), paragraph("in here")]),
      () => parent !== root && element.setAttribute("odd", anyJson(random, 1) as string),
      () => text?.insertEmbed(random.int(text.length + 1), { image: "x" }),
      () => text?.setAttribute("odd", "1"),
      () => text?.insertEmbed(random.int(text.length + 1), new Y.XmlElement("image")),
    ])();
  if (onlyOdd) return void odd();
  random.weighted<() => void>([
    [6, () => text?.insert(random.int(text.length + 1), random.pick(["r", "raw ", "é"]))],
    [
      4,
      () => {
        if (!text?.length) return;
        const at = random.int(text.length);
        text.delete(at, 1 + random.int(text.length - at));
      },
    ],
    [
      4,
      () => {
        if (!text?.length) return;
        const at = random.int(text.length);
        text.format(at, 1 + random.int(text.length - at), mark());
      },
    ],
    [2, () => root.insert(random.int(root.length + 1), [paragraph("raw line")])],
    [2, () => parent.length && parent.delete(random.int(parent.length), 1)],
    // A text beside another, as two people leave who both write in an empty line.
    [
      2,
      () => text && (text.parent as Yjs.XmlFragment).insert(random.int(2), [new Y.XmlText("two")]),
    ],
    [
      2,
      () => {
        const name = attributes.length ? random.pick(attributes) : undefined;
        if (!name) return;
        if (random.chance(0.2)) element.removeAttribute(name);
        else element.setAttribute(name, attributeValue(random, name) as string);
      },
    ],
    // Moved: gone here and new there.
    [
      2,
      () => {
        if (root.length < 2) return;
        const from = random.int(root.length);
        const own = root.get(from).clone();
        root.delete(from, 1);
        root.insert(random.int(root.length + 1), [own as Yjs.XmlElement]);
      },
    ],
    [wild ? 14 : 0, odd],
  ])();
}

const CLIENTS = [1501, 1502];

export class Peer {
  readonly config: { [name: string]: Json };
  readonly web: WebEditor;
  private toPhone: string[] = [];
  private toWeb: string[] = [];
  readonly threw: string[] = [];
  private clocks = new Map<number, number>();

  constructor(
    readonly plume: Plume,
    schema: Schema,
    private test: PlumeCase,
  ) {
    const { Y, web } = plume.shared!;
    const { client, user, focused, as } = test.shared!;
    (globalThis as { plumeNow?: () => number }).plumeNow = () => 0;
    const doc = new Y.Doc();
    doc.clientID = 77;
    const updates: string[] = [];
    const store = (update: Uint8Array) => updates.push(encode(update));
    doc.on("update", store);
    const { Node } = plume.model;
    const fragment = doc.getXmlFragment("default");
    doc.transact(() =>
      web.prosemirrorToYXmlFragment(Node.fromJSON(schema as never, test.doc) as never, fragment),
    );
    doc.off("update", store);
    const whole = encode(Y.encodeStateAsUpdate(doc));
    const missed: string[] = as === "late" ? [whole] : [];
    if (as === "gap") {
      const random = new Random(client);
      const other = new Y.Doc();
      other.clientID = 88;
      Y.applyUpdate(other, decode(whole));
      const made: Uint8Array[] = [];
      other.on("update", (update: Uint8Array) => made.push(update));
      for (let i = 0; i < 3; i++) other.transact(() => rawEdit(other, Y, random, false));
      for (const update of made) Y.applyUpdate(doc, update);
      missed.push(...made.slice(0, -1).map(encode));
      updates.splice(0, updates.length, whole, ...made.slice(-1).map(encode));
    }
    const state: { [name: string]: Json } =
      as === "late"
        ? {}
        : as === "updates" || as === "gap"
          ? { updates }
          : as === "v2"
            ? { state: encode(Y.encodeStateAsUpdateV2(doc)), version: 2 }
            : { state: encode(Y.encodeStateAsUpdate(doc)) };
    this.config = {
      ...state,
      client,
      ...(user === undefined ? {} : { user }),
      ...(focused ? { focused } : {}),
    };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "phone") this.toPhone.push(encode(update));
    });
    this.toPhone.push(...missed);
    // On a page with an element inside a text y-tiptap joins two texts again and again.
    doc.on("beforeTransaction", () => {
      if (++this.transactions > 5000) throw new Error("The web editor never ends");
    });
    this.web = new WebEditor(plume, schema, doc);
  }

  private transactions = 0;

  // Whether the engine's page can only be read now.
  locked = false;

  took(answer: string) {
    if (!answer.startsWith("{")) return;
    const { yjs, editable } = JSON.parse(answer) as { yjs?: string[]; editable?: boolean };
    if (editable !== undefined) this.locked = !editable;
    if (yjs) this.toWeb.push(...yjs);
  }

  edit(edit: PeerEdit, random: Random) {
    if (FAR.includes(edit)) this.far(edit as FarEdit, random);
    else if (edit === "wild" && random.chance(0.6)) this.elsewhere(random);
    else this.bearing(() => this.web.edit(edit, random));
  }

  private far(edit: FarEdit, random: Random) {
    const { Y } = this.plume.shared!;
    const { schema } = this.web.state;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.web.doc));
    for (const update of this.toWeb) Y.applyUpdate(doc, decode(update));
    doc.clientID = 99;
    const before = Y.encodeStateVector(doc);
    doc.transact(() => {
      if (edit === "empty") emptied(doc, Y, random);
      else if (edit === "fill") filled(doc, schema, Y, random);
      else if (edit === "move") moved(doc, schema, Y, random);
      else if (edit === "odd") rawEdit(doc, Y, random, true, true);
      else if (edit === "seam") seamed(doc, schema, Y, random);
      else if (edit === "join") joined(doc, schema, Y);
      else if (edit === "swap") swapped(doc, schema, Y, random);
      else {
        const stray = edit === "tidy" ? "none" : edit === "stray text" ? "text" : "block";
        strayEdit(doc, Y, stray, random);
      }
    });
    const update = encode(Y.encodeStateAsUpdate(doc, before));
    this.toPhone.push(update);
    this.toWeb.push(update);
  }

  // By someone without the web editor, which takes out what does not fit before anyone sees it.
  private elsewhere(random: Random) {
    const { Y } = this.plume.shared!;
    const { doc } = this.web;
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.clientID = 88;
    const before = Y.encodeStateVector(other);
    other.transact(() => rawEdit(other, Y, random, true));
    const update = Y.encodeStateAsUpdate(other, before);
    this.toPhone.push(encode(update));
    this.bearing(() => Y.applyUpdate(doc, update, "phone"));
  }

  // The web editor throws on some of what it has no place for, once the change is in its document.
  private bearing(run: () => void) {
    this.transactions = 0;
    try {
      run();
    } catch (error) {
      this.threw.push(String(error));
    }
  }

  // With `random` some come late, twice or out of order; what is late comes with a later call.
  private scrambled(waiting: string[], random: Random | null): string[] {
    if (!random) return waiting.splice(0);
    const now = waiting.splice(0).filter((update) => random.chance(0.8) || !waiting.push(update));
    if (now.length && random.chance(0.3)) now.push(random.pick(now));
    return now.sort(() => (random.chance(0.3) ? 1 : -1));
  }

  forPhone(random: Random | null): string[][] {
    const now = this.scrambled(this.toPhone, random);
    if (!now.length) return [];
    return !random || random.chance(0.6) ? [now] : now.map((update) => [update]);
  }

  arrive(random: Random | null) {
    const { Y } = this.plume.shared!;
    for (const update of this.scrambled(this.toWeb, random))
      this.bearing(() => Y.applyUpdate(this.web.doc, decode(update), "phone"));
  }

  // What another client says of itself, or the engine's own said again.
  presence(random: Random): string {
    const { Y } = this.plume.shared!;
    const { doc } = this.web;
    const types: Yjs.AbstractType<unknown>[] = [doc.getXmlFragment("default") as never];
    for (let at = 0; at < types.length && types.length < 60; at++) {
      const inner = types[at] as unknown as Yjs.XmlFragment;
      if (inner instanceof Y.XmlFragment) types.push(...(inner.toArray() as never[]));
    }
    const place = () => {
      const type = random.pick(types) as Yjs.XmlText;
      const { _length: length } = type as unknown as { _length: number };
      const assoc = random.pick([0, -1]);
      const own = Y.createRelativePositionFromTypeIndex(type, random.int(length + 1), assoc);
      const json = Y.relativePositionToJSON(own) as { [name: string]: Json };
      // As web editors up to 05806b55 have it for a caret in a line that is not on the page.
      if (random.chance(0.05)) json.item = { client: 900, clock: -1 - random.int(9) };
      return json;
    };
    const parts = Array.from({ length: 1 + random.int(2) }, () => {
      const client = random.chance(0.06) ? this.test.shared!.client : random.pick(CLIENTS);
      const last = this.clocks.get(client) ?? 0;
      const clock = random.chance(0.1) ? last : last + 1 + random.int(2);
      this.clocks.set(client, clock);
      const anchor = place();
      const state = random.weighted<() => Json>([
        [2, () => null],
        [1, () => ({ user: { name: "Reader" } })],
        [
          12,
          () => ({
            user: random.pick<Json>([
              { name: "Ana", color: "#d4553b" },
              { color: "red" },
              { name: "Bo", color: null, more: [1] },
              {},
            ]),
            cursor: { anchor, head: random.chance(0.4) ? anchor : place() },
          }),
        ],
        [1, () => ({ cursor: null, user: { name: "Ana" } })],
      ])();
      return { client, clock, state };
    });
    return encode(awarenessUpdate(parts));
  }

  destroy() {
    this.web.destroy();
    this.web.doc.destroy();
  }
}

export function awarenessUpdate(
  parts: readonly { client: number; clock: number; state: Json }[],
): Uint8Array {
  const out: number[] = [];
  const number = (value: number) => {
    for (; value > 127; value = Math.floor(value / 128)) out.push((value % 128) | 128);
    out.push(value);
  };
  number(parts.length);
  for (const { client, clock, state } of parts) {
    number(client);
    number(clock);
    const text = new TextEncoder().encode(JSON.stringify(state));
    number(text.length);
    out.push(...text);
  }
  return Uint8Array.from(out);
}

export const docOf = (plume: Plume, schema: Schema, json: string): Node =>
  plume.model.Node.fromJSON(schema as never, JSON.parse(json)) as never;

export function peerFor(reference: PlumeReference, test: PlumeCase): Peer {
  const { definition, open, shared } = test;
  const plume = shared!.unguarded ? (reference.unguarded ?? reference.plume) : reference.plume;
  return new Peer(plume, reference.schema(definition, open.mac, shared!.unguarded), test);
}
