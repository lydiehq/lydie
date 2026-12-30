// A document opened in two engines and a person's work on it: a view on what the first answers, and
// every answer of the second held to it.
import { ReferenceView } from "../../plume/test/view";
import { listening } from "./caught";
import type { Native } from "./native";
import { peerFor } from "./peer";
import type { Peer, PeerEdit } from "./peer";
import { definitionTexts } from "./plume";
import type { Plume } from "./plume";
import { mixSeed, Random } from "./random";
import type { Json } from "./runner";
import { commentSteps, prependSteps, randomSteps } from "./steps";

// What an engine does with a page that fails: "" for nothing.
export type Failing = "reads" | "shows" | "";

type Update = Parameters<ReferenceView["apply"]>[0];
type Range = NonNullable<ReferenceView["selection"]>;

// A place in the view when its turn comes: a block and an offset in it, both counted round, with a
// negative offset from the end.
export type At = [block: number, offset: number];

export type PlumeOp =
  | { do: "type"; text: string }
  | { do: "replace"; from: At; to: number; text: string; caret?: number; extend?: number }
  | { do: "ask"; from: At; to: At; text: string }
  | { do: "compose"; texts: string[]; open?: boolean }
  | { do: "compositionEnd" }
  | { do: "select"; anchor: At; head: At; blocks?: boolean }
  | { do: "intent"; intent: { type: string; [name: string]: Json }; stale?: boolean }
  | { do: "command"; name: string; args?: Json; block?: number }
  | {
      do: "event";
      name: string;
      block: number;
      container?: number;
      offset?: number;
      payload?: Json;
    }
  | { do: "copyPaste"; anchor: At; head: At; into?: At; html?: true }
  | { do: "wait"; ms: number }
  | { do: "remote"; seed: number; undoable: boolean }
  | { do: "remoteText"; text: string }
  | { do: "find"; ask: Json; of?: At }
  | { do: "decorate"; group: string; seed: number }
  | { do: "respond"; value: Json }
  | { do: "read"; what: "changes" | "copy" | "quote" | "snapshot"; anchor?: At; head?: At }
  | { do: "more"; count?: number }
  // On a shared page: what someone in the web editor does, and what of it arrives.
  | { do: "peer"; edit: PeerEdit; seed: number }
  | { do: "deliver"; to: "phone" | "web" | "both"; scrambled?: number }
  | { do: "presence"; seed: number }
  | { do: "focus"; on: boolean }
  | { do: "tick"; ms: number }
  | { do: "fail"; what: Failing }
  | { do: "comment"; seed: number }
  | { do: "prepend"; seed: number };

export type SharedPage = {
  client: number;
  // Content that does not fit is deleted, as the web editor does.
  unguarded?: boolean;
  user?: Json;
  focused?: boolean;
  // The state in the second format, or as the updates it came in; nothing yet, or without an update that the
  // last one builds on, which both come with what others write.
  as?: "v2" | "updates" | "late" | "gap";
};

export type PlumeCase = {
  definition: string;
  doc: Json;
  open: { mac: boolean; editable?: boolean; placeholder?: string; first?: number };
  shared?: SharedPage;
  ops: PlumeOp[];
};

export type PlumeEngine = {
  name: string;
  clock(now: number): void;
  fails(what: Failing): void;
  open(definition: string, config: object, shared?: SharedPage): string;
  // Whether shared pages of these options can be opened without losing any of it.
  check(definition: string, config: object): string;
  call(method: string, id: number, ...args: Json[]): string;
  close(id: number): string | void;
};

export type PlumeReference = PlumeEngine & {
  plume: Plume;
  unguarded?: Plume;
  doc(id: number): import("prosemirror-model").Node;
  schema(definition: string, mac: boolean, unguarded?: boolean): import("prosemirror-model").Schema;
};

export const isError = (answer: string) => answer.startsWith('{"error"');

type Parts = ReturnType<Plume["engine"]["createHostParts"]>;

// `unguarded`: the copy whose binding deletes what does not fit.
export function jsPlume(name: string, plume: Plume, unguarded?: Plume): PlumeReference {
  const opened = new Map<string, Parts & { schema: import("prosemirror-model").Schema }>();
  let next = 1;
  const sessions = new Map<number, [Parts, number]>();
  let now = 0;
  const attempt = (run: () => string): string => {
    const clock = globalThis as { plumeNow?: () => number };
    clock.plumeNow = () => now;
    try {
      return run();
    } catch (error) {
      return JSON.stringify({ error: (error as Error).name, message: (error as Error).message });
    }
  };
  const partsOf = (definition: string, mac: boolean, shared?: SharedPage) => {
    const from = shared?.unguarded ? unguarded! : plume;
    const key = `${definition} ${mac} ${!!shared} ${!!shared?.unguarded}`;
    let parts = opened.get(key);
    if (!parts) {
      const text = definitionTexts[definition]!;
      const { schema, preset } = from.definition.loadDocument(text, { mac });
      const own = { schema, preset: { ...preset, ...from.html.htmlClipboard(schema) } };
      if (shared) {
        const host = from.shared!.createCollabHost(own);
        parts = { host: host as never, get: (id) => host.session(id), add: () => 0, schema };
      } else parts = { ...from.engine.createHostParts(own), schema };
      opened.set(key, parts);
    }
    return parts;
  };
  return {
    name,
    plume,
    unguarded,
    clock: (ms) => void (now = ms),
    fails: (what) => void ((globalThis as { plumeFails?: Failing }).plumeFails = what),
    schema: (definition, mac, own = false) =>
      partsOf(definition, mac, { client: 0, unguarded: own }).schema,
    check: (definition, config) =>
      attempt(() => {
        const { host } = partsOf(definition, false, { client: 0 });
        return (host as never as { checkYjs(json: string): string }).checkYjs(
          JSON.stringify(config),
        );
      }),
    open(definition, config, shared) {
      const { mac = false } = config as { mac?: boolean };
      const parts = partsOf(definition, mac, shared);
      const host = parts.host as never as {
        [name in "open" | "openYjs"]: (json: string) => string;
      };
      return attempt(() => {
        const text = host[shared ? "openYjs" : "open"](JSON.stringify(config));
        const own = Number(/^\{"id":(\d+)/.exec(text)![1]);
        sessions.set(next, [parts, own]);
        return text.replace(/^\{"id":\d+/, `{"id":${next++}`);
      });
    },
    call(method, id, ...args) {
      const [parts, own] = sessions.get(id)!;
      const { host } = parts;
      // Not one of the host's: a view has them from the patches.
      if (method === "blocks") return attempt(() => JSON.stringify(parts.get(own).blocks));
      // The host takes text where the native one takes the value too.
      const given = args.map((arg) =>
        typeof arg === "object" && arg !== null ? JSON.stringify(arg) : (arg ?? undefined),
      );
      return attempt(() =>
        (host as never as Record<string, (...all: unknown[]) => string>)[method]!(own, ...given),
      );
    },
    close(id) {
      const [{ host }, own] = sessions.get(id)!;
      sessions.delete(id);
      return attempt(() => (host.close as (id: number) => string)(own) ?? "null");
    },
    doc: (id) => {
      const [parts, own] = sessions.get(id)!;
      return parts.get(own).state.doc as never;
    },
  };
}

export function nativePlume(native: Native): PlumeEngine {
  const loaded = new Map<string, number>();
  let opens = 0;
  const load = (definition: string) => {
    let id = loaded.get(definition);
    if (id === undefined) {
      const answer = native.call("load", JSON.stringify([definitionTexts[definition]!]));
      const made = (JSON.parse(answer) as { definition?: number }).definition;
      if (made === undefined) throw new Error(answer);
      loaded.set(definition, (id = made));
    }
    return id;
  };
  const saying = (answer: string) => {
    for (const line of JSON.parse(native.call("caught", "null")) as string[]) {
      const [, what, why] = /^(plume: [^:]*): (.*)$/s.exec(line)!;
      console.error(what, new Error(why));
    }
    return answer;
  };
  return {
    name: "native",
    clock: (now) => void native.call("clock", String(now)),
    fails(what) {
      const answer = native.call("fails", JSON.stringify(what));
      if (isError(answer) && what)
        throw new Error("Run `cargo build --release -p plume-ffi --features faults` first");
    },
    check: (definition, config) =>
      native.call("checkYjs", JSON.stringify([{ ...config, definition: load(definition) }])),
    open(definition, config, shared) {
      const own = { ...config, definition: load(definition) };
      if (shared) native.call("unguarded", JSON.stringify(!!shared.unguarded));
      // A host may send JSON or JSON's text.
      const asText = ++opens % 2 === 0;
      const method = shared ? "openYjs" : "open";
      return saying(native.call(method, JSON.stringify([asText ? JSON.stringify(own) : own])));
    },
    call(method, id, ...args) {
      const answer = saying(native.call(method, JSON.stringify([id, ...args])));
      // Text the JavaScript host gives as it is, and the native one as JSON.
      return method.startsWith("state") && answer.startsWith('"')
        ? (JSON.parse(answer) as string)
        : answer;
    },
    close: (id) => native.call("close", JSON.stringify([id])),
  };
}

export const isPlanted = (cause?: Error) => /(^|: )planted$/.test(cause?.message ?? "");

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, inner]) => [key, canonical(inner)]),
        )
      : value;

// Members may come in another order; an error is an error, whatever its words, but for a
// panic.
export function sameAnswer(a: string, b: string): boolean {
  if (b.startsWith('{"error":"panic"')) return false;
  if (a === b) return true;
  if (isError(a) || isError(b)) return isError(a) && isError(b);
  if (!/^[[{]/.test(a) || !/^[[{]/.test(b)) return false;
  // JavaScript cuts the reason a page is read-only for after fifty units of its content.
  if (/"reason":"[^"]*Invalid content/.test(a)) a = a.replace(/\\ud[89ab][\da-f]{2}/g, "\ufffd");
  return JSON.stringify(canonical(JSON.parse(a))) === JSON.stringify(canonical(JSON.parse(b)));
}

export type Difference = { index: number; method: string; want: string; got: string };
class Differs extends Error {
  constructor(readonly difference: Omit<Difference, "index">) {
    super("differs");
  }
}
class Ended extends Error {}

export type Ran = {
  difference: Difference | null;
  calls: number;
  // The JavaScript engine threw (the native one too), or sent what its own view cannot take.
  threw?: string;
  misfit?: string;
  // Both caught an error of their own in the middle of a change, the first of them.
  caught?: string;
  // The document breaks its schema.
  invalid?: boolean;
};

const clamp = (value: number, most: number) => Math.max(0, Math.min(most, value));
// The place itself, or the one before the character it is in the middle of.
export const wholeAt = (text: string, offset: number) =>
  /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(Math.max(0, offset - 1), offset + 1))
    ? offset - 1
    : offset;

const round = (value: number, size: number) => ((value % size) + size) % size;

export function runPair(reference: PlumeReference, other: PlumeEngine, test: PlumeCase): Ran {
  const ran: Ran = { difference: null, calls: 0 };
  let index = -1;
  const same = (method: string, want: string, got: string): string => {
    ran.calls++;
    if (!sameAnswer(want, got)) throw new Differs({ method, want, got });
    if (isError(want)) {
      ran.threw = `${method}: ${want}`;
      throw new Ended();
    }
    return want;
  };
  let now = 1_000_000;
  const tick = (ms: number) => {
    now += ms;
    reference.clock(now);
    other.clock(now);
  };
  tick(0);
  const fail = (what: Failing) => {
    reference.fails(what);
    other.fails(what);
  };
  const { shared } = test;
  const ids: number[] = [];
  let peer: Peer | undefined;
  if (shared && !(shared.unguarded ? reference.unguarded : reference.plume)?.shared)
    throw new Error("A shared page needs the reference that `sharedPlume` makes");
  try {
    peer = shared && peerFor(reference, test);
  } catch (error) {
    // No page to share: the document is not one.
    return { ...ran, threw: `page: ${String(error)}` };
  }
  try {
    const config = peer ? { ...test.open, ...peer.config } : { ...test.open, doc: test.doc };
    if (peer)
      same("check", reference.check(test.definition, config), other.check(test.definition, config));
    const answers = [reference, other].map((engine) => {
      const text = engine.open(test.definition, config, shared);
      if (!isError(text)) ids.push(Number(/^\{"id":(\d+)/.exec(text)![1]));
      return text.replace(/^\{"id":\d+,/, "{");
    });
    const opened = same("open", answers[0]!, answers[1]!);
    const [mine, theirs] = ids as [number, number];
    const asked = (engine: PlumeEngine, id: number, method: string, args: Json[]) => {
      const lines: string[] = [];
      const stop = listening(({ line, cause }) => {
        lines.push(line);
        if (!isPlanted(cause)) ran.caught ??= `${line}: ${String(cause)}`;
      });
      try {
        return { answer: engine.call(method, id, ...args), said: lines };
      } finally {
        stop();
      }
    };
    const call = (method: string, ...args: Json[]) => {
      const [want, got] = [
        asked(reference, mine, method, args),
        asked(other, theirs, method, args),
      ];
      const answer = same(method, want.answer, got.answer);
      if (want.said.join() !== got.said.join())
        throw new Differs({
          method: `${method}: caught`,
          want: want.said.join(),
          got: got.said.join(),
        });
      peer?.took(answer);
      return answer;
    };
    peer?.took(opened);
    const update = (method: string, ...args: Json[]) => JSON.parse(call(method, ...args)) as Update;
    try {
      reference.doc(mine).check();
    } catch {
      ran.invalid = true;
    }
    const view = new ReferenceView(
      {
        dispatch: (intent: Json) => update("dispatch", intent),
        subscribe: () => () => {},
      } as never,
      JSON.parse(opened) as never,
    );
    const run = new Work(view, call, update, tick, reference, mine, peer);
    for (const op of test.ops) {
      index++;
      if (op.do === "fail") fail(op.what);
      else run.op(op);
      call("document");
      if (shared) call("state");
    }
    index = test.ops.length;
    const blocks = call("blocks");
    if (
      !view.partial &&
      JSON.stringify(view.blocks) !== blocks &&
      !sameAnswer(blocks, JSON.stringify(view.blocks))
    )
      ran.misfit = "the view's blocks are not the engine's";
    if (shared) {
      call("stateVector");
      const [a, b] = ids.splice(0) as [number, number];
      same("close", reference.close(a) ?? "", other.close(b) ?? "");
    }
  } catch (thrown) {
    let error: unknown = thrown;
    // Both threw: what each is left with is still the same.
    if (error instanceof Ended && shared && ids.length === 2)
      try {
        const [mine, theirs] = ids as [number, number];
        for (const method of ["document", "state", "tick", "snapshot", "blocks"]) {
          const [want, got] = [reference.call(method, mine), other.call(method, theirs)];
          if (!sameAnswer(want, got)) throw new Differs({ method: `then ${method}`, want, got });
        }
      } catch (after) {
        error = after;
      }
    if (error instanceof Differs) ran.difference = { index, ...error.difference };
    else if (error instanceof Error && error.message.startsWith("view: "))
      ran.misfit = error.message;
    else if (!(error instanceof Ended)) throw error;
  } finally {
    if (test.ops.some((op) => op.do === "fail")) fail("");
    peer?.destroy();
    if (ids[0] !== undefined && reference) reference.close(ids[0]);
    if (ids[1] !== undefined) other.close(ids[1]);
  }
  return ran;
}

export class Work {
  constructor(
    private view: ReferenceView,
    private call: (method: string, ...args: Json[]) => string,
    private update: (method: string, ...args: Json[]) => Update,
    private tick: (ms: number) => void,
    private reference: PlumeReference,
    private id: number,
    private peer?: Peer,
    // A finger or a mouse puts no caret in the middle of a character.
    private whole = false,
  ) {}

  // -1 is the caret's block.
  private index(block: number): number {
    const { blocks, selection } = this.view;
    const caret = block < 0 ? blocks.findIndex(({ key }) => key === selection?.head.block) : -1;
    return caret < 0 ? round(block, blocks.length) : caret;
  }

  private point([block, offset]: At) {
    const { blocks } = this.view;
    const own = blocks[this.index(block)]!;
    return { block: own.key, offset: this.placed(own.text, round(offset, own.text.length + 1)) };
  }

  private placed = (text: string, offset: number) => (this.whole ? wholeAt(text, offset) : offset);

  private range = (anchor: At, head: At) => ({
    anchor: this.point(anchor),
    head: this.point(head),
  });

  private send(intent: { type: string; [name: string]: Json }) {
    return this.view.send(intent as never);
  }

  // Inside one text block the view changes its own text and reports it; otherwise it asks.
  private type(text: string, composing = false) {
    const { selection } = this.view;
    if (!selection) return;
    const { anchor, head } = selection;
    const whole = selection.blocks ?? selection.cells;
    if (anchor.block === head.block && !whole && this.view.block(head.block).kind === "text") {
      const [from, to] = anchor.offset <= head.offset ? [anchor, head] : [head, anchor];
      this.view.type(text, from, to, composing);
    } else this.send({ type: "edit", from: anchor, to: head, text, applied: false, composing });
  }

  op(op: PlumeOp) {
    const { view } = this;
    if (!view.blocks.length) return;
    // An app's own change to a locked page is an error, which ends the case: now and then is enough.
    const writes = "seed" in op && ["remote", "prepend", "comment"].includes(op.do);
    if (writes && this.peer?.locked && op.seed % 16) return;
    switch (op.do) {
      case "type":
        for (const char of op.text) this.type(char);
        return;
      case "replace": {
        const from = this.point(op.from);
        const { text, kind } = view.block(from.block);
        // With whole blocks or cells selected a view changes no text itself.
        if (kind !== "text" || !view.selection || view.selection.blocks || view.selection.cells)
          return;
        const end = this.placed(text, Math.min(text.length, from.offset + op.to));
        const to = { ...from, offset: end };
        const length = text.length - (to.offset - from.offset) + op.text.length;
        const caret =
          op.caret === undefined && op.extend === undefined
            ? undefined
            : { ...from, offset: round(op.caret ?? from.offset + op.text.length, length + 1) };
        const head = caret && { ...caret, offset: clamp(caret.offset - (op.extend ?? 0), length) };
        view.type(op.text, from, to, false, caret && { anchor: caret, head: head! });
        return;
      }
      case "ask":
        this.send({
          type: "edit",
          from: this.point(op.from),
          to: this.point(op.to),
          text: op.text,
          applied: false,
        });
        return;
      case "compose":
        for (const text of op.texts) {
          const marked = view.last?.composing;
          if (!marked) this.type(text, true);
          else {
            const { block, from, to } = marked;
            view.type(text, { block, offset: from }, { block, offset: to }, true);
          }
        }
        if (!op.open) this.send({ type: "compositionEnd" });
        return;
      case "compositionEnd":
        this.send({ type: "compositionEnd" });
        return;
      case "select":
        this.send({
          type: "select",
          ...this.range(op.anchor, op.head),
          ...(op.blocks ? { blocks: true } : {}),
        });
        return;
      case "intent":
        if (op.stale) view.rev--;
        this.send(op.intent);
        return;
      case "command": {
        const { name, args } = op;
        const intent: Parameters<Work["send"]>[0] = { type: "command", name };
        if (args !== undefined) intent.args = args;
        if (op.block !== undefined) intent.block = this.held(op.block);
        this.send(intent);
        return;
      }
      case "event": {
        const block = view.blocks[this.index(op.block)]!;
        const { containers } = block;
        const inside = op.container !== undefined && containers.length;
        const key = inside ? containers[round(op.container!, containers.length)]!.key : block.key;
        this.send({
          type: "event",
          key,
          name: op.name,
          ...(op.offset === undefined ? {} : { offset: round(op.offset, block.text.length + 1) }),
          ...(op.payload === undefined ? {} : { payload: op.payload }),
        });
        return;
      }
      case "copyPaste": {
        const copied = JSON.parse(this.call("copy", this.range(op.anchor, op.head) as never)) as {
          text: string;
          fragment: Json;
          html: string;
        } | null;
        if (op.into) this.send({ type: "select", ...this.range(op.into, op.into) });
        if (!copied) return;
        const { text, fragment, html } = copied;
        this.send({ type: "paste", text, ...(op.html ? { html } : { fragment }) });
        return;
      }
      case "wait":
        this.tick(op.ms);
        return;
      case "remote": {
        const { transform } = this.peer?.plume ?? this.reference.plume;
        const doc = this.reference.doc(this.id);
        const steps = randomSteps(new Random(op.seed), doc, transform, this.whole);
        view.apply(this.update("transact", steps, { undoable: op.undoable }));
        return;
      }
      case "remoteText":
        view.apply(this.update("remote", op.text));
        return;
      case "find": {
        let { ask } = op;
        if (op.of) {
          const { block, offset } = this.point(op.of);
          ask = { query: view.block(block).text.slice(offset, offset + 1 + (offset % 3)) };
        }
        view.apply(this.update("find", ask));
        return;
      }
      case "decorate":
        view.apply(this.update("decorate", op.group, this.decorations(new Random(op.seed))));
        return;
      case "respond": {
        const asked = view.requests.filter((request) => "id" in request && request.id);
        const id = (asked[asked.length - 1] as { id?: string } | undefined)?.id ?? "page1";
        this.send({ type: "command", name: "respond", args: { id, value: op.value } });
        return;
      }
      case "read":
        if (op.what === "snapshot") {
          const { blocks, rev, selection } = JSON.parse(this.call("snapshot")) as Update & {
            blocks: ReferenceView["blocks"];
          };
          Object.assign(view, { blocks, rev, selection, partial: false });
        } else if (op.what === "changes") this.call("changes");
        else if (op.anchor && op.head) this.call(op.what, this.range(op.anchor, op.head) as Json);
        else this.call(op.what);
        return;
      case "more":
        view.apply(this.update("more", ...(op.count === undefined ? [] : [op.count])));
        return;
      case "peer":
        this.peer!.edit(op.edit, new Random(op.seed));
        return;
      case "deliver": {
        const random = op.scrambled === undefined ? null : new Random(op.scrambled);
        if (op.to !== "web")
          for (const batch of this.peer!.forPhone(random))
            if (batch.length === 1) view.apply(this.update("applyUpdate", batch[0]!));
            else view.apply(this.update("applyUpdates", batch));
        if (op.to !== "phone") this.peer!.arrive(random);
        return;
      }
      case "presence":
        view.apply(this.update("applyAwareness", this.peer!.presence(new Random(op.seed))));
        return;
      case "focus":
        view.apply(this.update("setFocused", op.on));
        return;
      case "tick":
        this.tick(op.ms);
        view.apply(this.update("tick"));
        return;
      case "prepend":
      case "comment": {
        const make = op.do === "comment" ? commentSteps : prependSteps;
        const steps = make(new Random(op.seed), this.reference.doc(this.id), this.whole);
        if (steps.length) view.apply(this.update("transact", steps));
      }
    }
  }

  private held(at: number): string {
    const keys = this.view.blocks.flatMap((block) => [
      block.key,
      ...block.containers.map((container) => container.key),
    ]);
    return keys[round(at, keys.length)]!;
  }

  private decorations(random: Random): Json {
    const { size } = this.reference.doc(this.id).content;
    const at = (): At => [random.int(60), random.int(30)];
    return Array.from({ length: random.int(5) }, (_, i): Json => {
      const common = {
        id: `d${random.int(9)}${i}`,
        type: random.pick(["comment", "caret", "keyword"]),
        ...(random.chance(0.4) ? { attrs: { resolved: random.chance(0.5) } } : {}),
      };
      const kind = random.next();
      if (kind < 0.35) {
        const from = random.int(size + 1);
        const to = random.chance(0.2) ? from : from + random.int(size + 1 - from);
        return { ...common, from, to };
      }
      if (kind < 0.6) return { ...common, ...(this.range(at(), at()) as Range) } as Json;
      const { block, offset } = this.point(at());
      const { text } = this.view.block(block);
      const end = offset + 1 + random.int(random.chance(0.4) ? 2 : 8);
      const near = {
        ...(random.chance(0.5) ? { prefix: text.slice(Math.max(0, offset - 5), offset) } : {}),
        ...(random.chance(0.6) ? { suffix: text.slice(end, end + 5) } : {}),
      };
      const passage = text.slice(offset, end);
      const quote = random.weighted([
        [8, passage],
        [3, passage.replaceAll(" ", " \n")],
        [1, "nowhere at all"],
      ]);
      return { ...common, quote: { quote, ...near } };
    });
  }
}

export function* smaller(test: PlumeCase): Generator<PlumeCase> {
  const { ops } = test;
  for (let size = ops.length >> 1; size >= 1; size >>= 1)
    for (let i = 0; i + size <= ops.length; i += size)
      yield { ...test, ops: [...ops.slice(0, i), ...ops.slice(i + size)] };
  const paths: (string | number)[][] = [];
  const walk = (value: Json, path: (string | number)[]) => {
    if (typeof value !== "object" || value === null) return void paths.push(path);
    if (path.length > 1) paths.push(path);
    for (const key of Array.isArray(value) ? value.keys() : Object.keys(value))
      walk((value as never)[key], [...path, key]);
  };
  walk(test.doc, ["doc"]);
  walk(ops as Json, ["ops"]);
  walk(test.open, ["open"]);
  for (const path of paths) {
    const key = path[path.length - 1]!;
    const edit = (change: (holder: never) => void): PlumeCase => {
      const copy = structuredClone(test);
      let holder: unknown = copy;
      for (const step of path.slice(0, -1)) holder = (holder as never)[step];
      change(holder as never);
      return copy;
    };
    let value: unknown = test;
    for (const step of path) value = (value as never)[step];
    if (typeof key === "number") {
      if (path[path.length - 2] === "content" || path[path.length - 2] === "texts") {
        yield edit((holder: unknown[]) => holder.splice(key, 1));
        const inner = (value as { content?: Json[] }).content;
        if (inner) yield edit((holder: unknown[]) => holder.splice(key, 1, ...inner));
      } else if (typeof value === "number" && value > 0)
        for (const next of new Set([0, value >> 1, value - 1]))
          yield edit((holder: unknown[]) => (holder[key] = next));
    } else if (
      ["marks", "attrs", "caret", "extend", "html", "blocks", "first", "placeholder"].includes(key)
    )
      yield edit((holder: Record<string, unknown>) => delete holder[key]);
    else if (key === "text" && typeof value === "string" && value.length > 1) {
      yield edit((holder: { text: string }) => (holder.text = value.slice(0, value.length >> 1)));
      yield edit((holder: { text: string }) => (holder.text = value.slice(value.length >> 1)));
      for (let i = 0; i < Math.min(12, value.length); i++)
        yield edit((holder: { text: string }) => {
          holder.text = value.slice(0, i) + value.slice(i + 1);
        });
    }
  }
}

// The smallest case it can find where the same method still differs.
export function shrinkPair(
  reference: PlumeReference,
  other: PlumeEngine,
  failing: PlumeCase,
  budget = 6000,
): PlumeCase {
  const { method } = runPair(reference, other, failing).difference ?? {};
  let best = failing;
  for (let improved = true; improved && budget > 0;) {
    improved = false;
    for (const candidate of smaller(best)) {
      if (budget-- <= 0) break;
      try {
        const { difference, invalid } = runPair(reference, other, candidate);
        if (invalid || difference?.method !== method) continue;
      } catch {
        continue;
      }
      best = candidate;
      improved = true;
      break;
    }
  }
  return best;
}

export const caseSeed = (seed: number, index: number) => mixSeed(seed, index);
