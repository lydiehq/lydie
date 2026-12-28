// micromark's own constructs, held to time in proportion to the text. Each of them looks ahead for its
// end, or back for its start, from every place it may begin, so a line of openers that nothing closes
// took the square of its length or more. Here each remembers what an earlier look has shown.
// What is read is micromark's to the letter: linear.test.ts compares the two.
import { resolveAll } from "micromark-util-resolve-all";
import type {
  Code,
  Construct,
  Effects,
  Event,
  Extension,
  Point,
  State,
  Token,
  TokenizeContext,
} from "micromark-util-types";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    lydieFolded: "lydieFolded";
  }
}

// The construct ours stands for. It is still in the parser's list, only disabled by its name.
function original(
  context: TokenizeContext,
  code: number,
  name: string,
  content: "text" | "flow" = "text",
): Construct {
  const list = context.parser.constructs[content]![code] as Construct[];
  return list.find((construct) => construct.name === name)!;
}

// The labels that link and footnote definitions elsewhere in the document give a meaning, as
// `normalizeIdentifier` writes them.
export type Defined = { links: string[]; footnotes: string[] };

const definedOf = new WeakMap<object, Defined>();

// An extension that has them defined: an entry of its own among the parser's constructs.
export const definedElsewhere = (defined: Defined): Extension => {
  const entry = {};
  definedOf.set(entry, defined);
  return { lydieDefined: { null: [entry] } } as Extension;
};

const told = new WeakSet<object>();

// Before text is read, when the parser has seen every definition of its own.
function defineOthers(context: TokenizeContext): void {
  const parser = context.parser as TokenizeContext["parser"] & { gfmFootnotes?: string[] };
  if (told.has(parser)) return;
  told.add(parser);
  const { lydieDefined } = parser.constructs as { lydieDefined?: { null: object[] } };
  const others = lydieDefined && definedOf.get(lydieDefined.null[0]!);
  if (!others) return;
  const together = (own: string[], more: string[]) => [...new Set([...own, ...more])];
  parser.defined = together(parser.defined, others.links);
  parser.gfmFootnotes = together(parser.gfmFootnotes ?? [], others.footnotes);
}

// What is known of the rest of a text being read, by the tokenizer reading it.
type Known = {
  // Where the last run of backticks of each length starts, once the whole rest was read for one.
  codeRuns?: Map<number, Point>;
  // The kinds of HTML that nothing further on ends.
  html: Set<string>;
  // A link title in parentheses that opens before this place does not make a link.
  titleUntil?: Point | "end";
};
const known = new WeakMap<TokenizeContext, Known>();

function knownOf(context: TokenizeContext): Known {
  let found = known.get(context);
  if (!found) known.set(context, (found = { html: new Set() }));
  return found;
}

const isBefore = (a: Point, b: Point) =>
  a._index < b._index || (a._index === b._index && a._bufferIndex < b._bufferIndex);

// A stretch of events that is done, standing in a list as one event so that what is around it does not
// go through it again. None is left when the tokenizer is done.
type Folded = Token & { type: "lydieFolded"; events: Event[] };

function fold(events: Event[], context: TokenizeContext): Event {
  const { start } = events[0]![1];
  const token: Folded = {
    type: "lydieFolded",
    start,
    end: events[events.length - 1]![1].end,
    events,
  };
  return ["enter", token, context];
}

function unfold(events: Event[]): Event[] {
  if (!events.some((event) => event[1].type === "lydieFolded")) return events;
  const out: Event[] = [];
  const open = [{ events, at: 0 }];
  while (open.length > 0) {
    const list = open[open.length - 1]!;
    if (list.at === list.events.length) {
      open.pop();
      continue;
    }
    const event = list.events[list.at++]!;
    if (event[1].type === "lydieFolded") open.push({ events: (event[1] as Folded).events, at: 0 });
    else out.push(event);
  }
  return out;
}

// micromark holds on to the list it gave: the events have to be changed there.
function replaceAll(events: Event[], by: Event[]): Event[] {
  if (events === by) return events;
  events.length = 0;
  for (const event of by) events.push(event);
  return events;
}

const SPANS = new Set(["emphasis", "strong", "strikethrough", "lydieHighlight", "link", "image"]);

function foldSpans(events: Event[], context: TokenizeContext): Event[] {
  const out: Event[] = [];
  for (let at = 0; at < events.length; at++) {
    const event = events[at]!;
    if (event[0] === "enter" && SPANS.has(event[1].type)) {
      const from = at;
      while (events[at]![0] !== "exit" || events[at]![1] !== event[1]) at++;
      out.push(fold(events.slice(from, at + 1), context));
    } else out.push(event);
  }
  return out;
}

type Opener = {
  // Of its exit in the list.
  at: number;
  token: Token;
  marker: number;
  // By the kind of a closer: the next opener down that such a closer has not been refused by.
  next: number[];
};

type Pairing = {
  sequence: Token["type"];
  // Closers of one kind are refused by the same openers.
  kind(closer: Token, marker: number): number;
  matches(opener: Opener, closer: Token, marker: number): boolean;
  // The events of the pair. A sequence keeps what the pair did not use of it.
  span(opener: Token, closer: Token, inner: Event[], context: TokenizeContext): Event[];
  // Whether a pair always uses all of both sequences.
  whole: boolean;
};

const length = (token: Token) => token.end.offset - token.start.offset;

// A pair is being looked for inside another one, whose finder unfolds them all.
let isInside = false;

// Pairs each closer with the nearest opener that takes it, from left to right.
function pairDelimiters(pairing: Pairing): NonNullable<Construct["resolveAll"]> {
  const { sequence, whole } = pairing;

  function pair(events: Event[], context: TokenizeContext): Event[] {
    const out: Event[] = [];
    const openers: Opener[] = [];
    for (const event of events) {
      const token = event[1];
      if (token.type !== sequence) {
        out.push(event);
        continue;
      }
      if (event[0] === "exit") continue;
      const marker = context.sliceSerialize(token).charCodeAt(0);
      let isUsed = false;
      while (token._close && !isUsed) {
        const kind = pairing.kind(token, marker);
        const refused: Opener[] = [];
        let found = openers.length - 1;
        while (found >= 0 && !pairing.matches(openers[found]!, token, marker)) {
          refused.push(openers[found]!);
          found = openers[found]!.next[kind] ?? found - 1;
        }
        if (found < 0) {
          for (const opener of refused) opener.next[kind] = -1;
          break;
        }
        const opener = openers[found]!;
        const inner = resolveAll(
          context.parser.constructs.insideSpan.null!,
          out.splice(opener.at + 1),
          context,
        );
        const span = pairing.span(opener.token, token, inner, context);
        openers.length = found + 1;
        if (whole || length(opener.token) === 0) {
          openers.pop();
          out.length -= 2;
        }
        out.push(fold(span, context));
        isUsed = whole || length(token) === 0;
      }
      if (isUsed) continue;
      out.push(["enter", token, context], ["exit", token, context]);
      if (token._open) openers.push({ at: out.length - 1, token, marker, next: [] });
    }
    for (const [, token] of out) if (token.type === sequence) token.type = "data";
    return out;
  }

  return function resolve(events, context) {
    if (!events.some((event) => event[1].type === sequence)) return events;
    if (isInside) return pair(events, context);
    isInside = true;
    try {
      const spans = foldSpans(unfold(events), context);
      return replaceAll(events, unfold(pair(spans, context)));
    } finally {
      isInside = false;
    }
  };
}

const around = (
  group: Token,
  opening: Token,
  text: Token,
  inner: Event[],
  closing: Token,
  context: TokenizeContext,
): Event[] => {
  const out: Event[] = [
    ["enter", group, context],
    ["enter", opening, context],
    ["exit", opening, context],
    ["enter", text, context],
  ];
  for (const event of inner) out.push(event);
  out.push(
    ["exit", text, context],
    ["enter", closing, context],
    ["exit", closing, context],
    ["exit", group, context],
  );
  return out;
};

// Markers that count only as they are written: the nearest opener is the one.
export function pairWhole(types: {
  temporary: Token["type"];
  sequence: Token["type"];
  group: Token["type"];
  text: Token["type"];
}): NonNullable<Construct["resolveAll"]> {
  return pairDelimiters({
    sequence: types.temporary,
    whole: true,
    kind: length,
    matches: (opener, closer) => length(opener.token) === length(closer),
    span(opener, closer, inner, context) {
      opener.type = types.sequence;
      closer.type = types.sequence;
      const group = { type: types.group, start: { ...opener.start }, end: { ...closer.end } };
      const text = { type: types.text, start: { ...opener.end }, end: { ...closer.start } };
      return around(group, opener, text, inner, closer, context);
    },
  });
}

const ASTERISK = 42;
const UNDERSCORE = 95;

const moved = (point: Point, by: number): Point => ({
  ...point,
  column: point.column + by,
  offset: point.offset + by,
  _bufferIndex: point._bufferIndex + by,
});

const attention: Construct = {
  name: "lydieAttention",
  tokenize(effects, ok, nok) {
    return original(this, ASTERISK, "attention").tokenize.call(this, effects, ok, nok);
  },
  resolveAll: pairDelimiters({
    sequence: "attentionSequence",
    whole: false,
    kind: (closer, marker) =>
      (length(closer) % 3) + (closer._open ? 3 : 0) + (marker === ASTERISK ? 6 : 0),
    matches({ token, marker: ownMarker }, closer, marker) {
      if (ownMarker !== marker) return false;
      // CommonMark's rule of three.
      const size = length(closer);
      return !(
        (token._close || closer._open) &&
        size % 3 !== 0 &&
        (length(token) + size) % 3 === 0
      );
    },
    span(opener, closer, inner, context) {
      const strong = length(opener) > 1 && length(closer) > 1;
      const used = strong ? 2 : 1;
      const sequence = strong ? "strongSequence" : "emphasisSequence";
      const opening: Token = {
        type: sequence,
        start: moved(opener.end, -used),
        end: { ...opener.end },
      };
      const closing: Token = {
        type: sequence,
        start: { ...closer.start },
        end: moved(closer.start, used),
      };
      const text: Token = {
        type: strong ? "strongText" : "emphasisText",
        start: { ...opener.end },
        end: { ...closer.start },
      };
      const group: Token = {
        type: strong ? "strong" : "emphasis",
        start: { ...opening.start },
        end: { ...closing.end },
      };
      opener.end = { ...opening.start };
      closer.start = { ...closing.end };
      return around(group, opening, text, inner, closing, context);
    },
  }),
};

const BACKTICK = 96;

const codeText: Construct = {
  name: "lydieCodeText",
  previous(code) {
    return original(this, BACKTICK, "codeText").previous!.call(this, code);
  },
  resolve(events, context) {
    return original(context, BACKTICK, "codeText").resolve!(events, context);
  },
  tokenize(effects, ok, nok) {
    const memory = knownOf(this);
    const start = this.now();
    const now = this.now;
    const fail = (code: Code) => {
      if (code === null) memory.codeRuns ??= runsOf(this.sliceStream({ start, end: now() }), start);
      return nok(code);
    };
    const first = original(this, BACKTICK, "codeText").tokenize.call(this, effects, ok, fail);
    if (!memory.codeRuns) return first;
    let size = 0;
    const opening =
      (state: State): State =>
      (code) => {
        if (code === BACKTICK) {
          size++;
          return opening(state(code)!);
        }
        const last = memory.codeRuns!.get(size);
        return last && isBefore(start, last) ? state(code) : nok(code);
      };
    return opening(first);
  },
};

// The last run of backticks of each length, from `start` on.
function runsOf(chunks: Code[] | (Code | string)[], start: Point): Map<number, Point> {
  const runs = new Map<number, Point>();
  chunks.forEach((chunk, at) => {
    if (typeof chunk !== "string") return;
    const from = at === 0 ? Math.max(0, start._bufferIndex) : 0;
    for (const { 0: run, index } of chunk.matchAll(/`+/g))
      runs.set(run.length, { ...start, _index: start._index + at, _bufferIndex: from + index });
  });
  return runs;
}

const LESS_THAN = 60;
// What reads on until its own end, however far.
const HTML_KINDS: [kind: string, start: RegExp][] = [
  ["comment", /^<!--$/],
  ["cdata", /^<!\[$/],
  ["declaration", /^<![a-z]$/i],
  ["instruction", /^<\?$/],
];

const htmlText: Construct = {
  name: "lydieHtmlText",
  add: "after",
  tokenize(effects, ok, nok) {
    const { html } = knownOf(this);
    let kind: string | undefined;
    const fail = (code: Code) => {
      if (code === null && kind) html.add(kind);
      return nok(code);
    };
    const first = original(this, LESS_THAN, "htmlText").tokenize.call(this, effects, ok, fail);
    const opening =
      (state: State, before: string): State =>
      (code) => {
        const after = state(code);
        if (code === null || code < 0) return after;
        const text = before + String.fromCharCode(code);
        kind = HTML_KINDS.find(([, start]) => start.test(text))?.[0];
        if (kind) return html.has(kind) ? nok : after;
        return text === "<" || text === "<!" || text === "<!-" ? opening(after!, text) : after;
      };
    return opening(first, "");
  },
};

const LEFT_PARENTHESIS = 40;
const RIGHT_BRACKET = 93;

const longest = new WeakMap<readonly string[], { count: number; length: number }>();

function longestOf(identifiers: readonly string[]): number {
  let found = longest.get(identifiers);
  if (found?.count !== identifiers.length) {
    found = {
      count: identifiers.length,
      length: identifiers.reduce((most, { length }) => Math.max(most, length), 0),
    };
    longest.set(identifiers, found);
  }
  return found.length;
}

// As much of a label as it takes to tell that it is none of `defined`.
function labelIn(text: string, defined: readonly string[]): string {
  if (defined.length === 0) return "";
  const most = longestOf(defined);
  for (let size = 2 * most + 16; size < text.length; size *= 2) {
    const part = text.slice(0, size);
    if (part.replace(/[\t\n\r ]+/g, " ").trim().length > most) return part;
  }
  return text;
}

const labelEnd: Construct = {
  name: "lydieLabelEnd",
  tokenize(effects, ok, nok) {
    defineOthers(this);
    // Its label is all it reads through this.
    const self = Object.create(this, {
      sliceSerialize: {
        value: (token: Token) =>
          labelIn(
            this.parser.defined.length === 0 ? "" : this.sliceSerialize(token),
            this.parser.defined,
          ),
      },
    }) as TokenizeContext;
    const attempt: Effects["attempt"] = (construct, yes, no) => {
      const other = effects.attempt(construct, yes, no);
      return (code) =>
        code === LEFT_PARENTHESIS
          ? effects.attempt(resourceOf(construct as Construct), yes, no)(code)
          : other(code);
    };
    return original(this, RIGHT_BRACKET, "labelEnd").tokenize.call(
      self,
      { ...effects, attempt },
      ok,
      nok,
    );
  },
  resolveTo(events, context) {
    return foldLabel(
      original(context, RIGHT_BRACKET, "labelEnd").resolveTo!(events, context),
      context,
    );
  },
  resolveAll(events, context) {
    // Brackets that begin no link may have been folded away from it.
    return original(context, RIGHT_BRACKET, "labelEnd").resolveAll!(
      replaceAll(events, unfold(events)),
      context,
    );
  },
};

// The text of the link or image that `events` ends with, folded.
function foldLabel(events: Event[], context: TokenizeContext): Event[] {
  const group = events[events.length - 1]![1];
  let from = events.length - 1;
  while (events[from]![1] !== group || events[from]![0] !== "enter") from--;
  while (events[from]![1].type !== "labelText") from++;
  const text = events[from]![1];
  let to = events.length - 1;
  while (events[to]![1] !== text) to--;
  // Not worth it for the usual link.
  if (to - from < 32) return events;
  const rest = events.splice(from + 1);
  const count = to - from - 1;
  let start = 0;
  const foldUntil = (end: number) => {
    if (end > start) events.push(fold(rest.slice(start, end), context));
    start = end;
  };
  for (let at = 0; at < count; at++) {
    if (rest[at]![1].type !== "lineEnding" || rest[at]![0] !== "enter") continue;
    // The tokenizer looks for a hard break in the text before each line's end.
    foldUntil(rest[at - 1]?.[1].type === "data" ? at - 2 : at);
    for (; start < at + 2; start++) events.push(rest[start]!);
  }
  foldUntil(count);
  for (; start < rest.length; start++) events.push(rest[start]!);
  return events;
}

// `(url "title")`. A title in parentheses may hold more openers like its own, each of which would read
// on to the same end.
function resourceOf(resource: Construct): Construct {
  return {
    ...resource,
    tokenize(effects, ok, nok) {
      const memory = knownOf(this);
      const start = this.now();
      let isOver = false;
      const state = resource.tokenize.call(
        this,
        effects,
        (code) => {
          isOver = true;
          return ok(code);
        },
        (code) => {
          isOver = true;
          const [opening, closing] = titleMarkers(this.events);
          if (opening && this.sliceSerialize(opening) === "(")
            memory.titleUntil = closing?.start ?? "end";
          return nok(code);
        },
      );
      const until = memory.titleUntil;
      const isKnown = (at: Point) => !!until && (until === "end" || isBefore(at, until));
      if (!isKnown(start)) return state;
      const watched =
        (inside: State): State =>
        (code) => {
          const next = inside(code);
          if (isOver || !next) return next;
          const last = this.events[this.events.length - 1]![1];
          const isTitle = code === LEFT_PARENTHESIS && last.type === "resourceTitleMarker";
          return isTitle && isKnown(last.start) ? nok : watched(next);
        };
      return watched(state);
    },
  };
}

function titleMarkers(events: Event[]): Token[] {
  const found: Token[] = [];
  for (let at = events.length - 1; at >= 0; at--) {
    const [kind, token] = events[at]!;
    if (token.type === "resourceMarker") break;
    if (kind === "enter" && token.type === "resourceTitleMarker") found.unshift(token);
  }
  return found;
}

// `![^a]`, a footnote after an exclamation mark, looks back for its `![` from every `]`.
// Labels are at most 999 characters, with no space and no bracket that is not escaped.
const FOOTNOTE_LABEL = /^[\t\n\r ]*\^[^\t\n\r ]{1,1100}[\t\n\r ]*$/;

const footnoteAfterBang = (construct: Construct): Construct => ({
  ...construct,
  tokenize(effects, ok, nok) {
    defineOthers(this);
    const { gfmFootnotes } = this.parser as { gfmFootnotes?: string[] };
    const start = this._labelStarts?.[this._labelStarts.length - 1];
    const mayBe =
      gfmFootnotes?.length &&
      start?._balanced &&
      start.type === "labelImage" &&
      FOOTNOTE_LABEL.test(this.sliceSerialize({ start: start.end, end: this.now() }));
    return mayBe ? construct.tokenize.call(this, effects, ok, nok) : nok;
  },
});

const footnoteCall = (construct: Construct): Construct => ({
  ...construct,
  tokenize(effects, ok, nok) {
    defineOthers(this);
    return construct.tokenize.call(this, effects, ok, nok);
  },
});

// Whether a bracket is open, where GFM starts no link: micromark walks back to it from every word.
function isInBrackets(context: TokenizeContext): boolean {
  const starts = context._labelStarts ?? [];
  for (let at = starts.length - 1; at >= 0; at--) if (!starts[at]!._balanced) return true;
  return false;
}

const outsideBrackets = (construct: Construct): Construct => ({
  ...construct,
  tokenize(effects, ok, nok) {
    if (isInBrackets(this)) return nok;
    return construct.tokenize.call(this, effects, ok, nok);
  },
});

// At each punctuation mark in a link's domain and path, micromark reads on to see whether only
// more of it follows.
const urlAutolink = (construct: Construct): Construct => {
  const outside = outsideBrackets(construct);
  return {
    ...outside,
    tokenize(effects, ok, nok) {
      // Up to here a look that began before it failed.
      let failed: Point | null = null;
      const now = this.now;
      const trailOf = (trail: Construct): Construct => ({
        ...trail,
        tokenize(inner, yes, no) {
          if (failed && isBefore(now(), failed)) return no;
          return trail.tokenize.call(this, inner, yes, (code) => {
            failed = now();
            return no(code);
          });
        },
      });
      const partOf = (part: Construct): Construct => ({
        ...part,
        tokenize(inner, yes, no) {
          const check: Effects["check"] = (trail, is, isNot) =>
            inner.check(trailOf(trail as Construct), is, isNot);
          return part.tokenize.call(this, { ...inner, check }, yes, no);
        },
      });
      const attempt: Effects["attempt"] = (part, yes, no) =>
        effects.attempt(partOf(part as Construct), yes, no);
      return outside.tokenize.call(this, { ...effects, attempt }, ok, nok);
    },
  };
};

const GFM: Record<string, (construct: Construct) => Construct> = {
  gfmFootnoteCall: footnoteCall,
  gfmPotentialFootnoteCall: footnoteAfterBang,
  emailAutolink: outsideBrackets,
  wwwAutolink: urlAutolink,
  protocolAutolink: urlAutolink,
  strikethrough: (construct) => ({
    ...construct,
    resolveAll: pairWhole({
      temporary: "strikethroughSequenceTemporary",
      sequence: "strikethroughSequence",
      group: "strikethrough",
      text: "strikethroughText",
    }),
  }),
};

// GFM's extension with the constructs above in place of its own.
export function linearGfm(gfm: Extension): Extension {
  const ours = new Map<Construct, Construct>();
  const replace = (construct: Construct): Construct => {
    const make = GFM[construct.name ?? ""];
    if (!make) return construct;
    if (!ours.has(construct)) ours.set(construct, make(construct));
    return ours.get(construct)!;
  };
  const text: Record<string, Construct | Construct[]> = {};
  for (const [code, value] of Object.entries(gfm.text!) as [string, Construct | Construct[]][])
    text[code] = Array.isArray(value) ? value.map(replace) : replace(value);
  return {
    ...gfm,
    text: text as Extension["text"],
    insideSpan: { null: (gfm.insideSpan!.null as Construct[]).map(replace) },
  };
}

const DASH = 45;
const EQUALS = 61;

// micromark copies all that is before a heading for each one underlined.
const setextUnderline = (code: number): Construct => ({
  name: "lydieSetextUnderline",
  tokenize(effects, ok, nok) {
    return original(this, code, "setextUnderline", "flow").tokenize.call(this, effects, ok, nok);
  },
  resolveTo(events, context) {
    let from = events.length - 1;
    while (events[from]![0] !== "enter" || events[from]![1].type !== "content") from--;
    const own = events.splice(from);
    const { resolveTo } = original(context, code, "setextUnderline", "flow");
    for (const event of resolveTo!(own, context)) events.push(event);
    return events;
  },
});

// In place of CommonMark's own. Before every other extension, or `insideSpan` runs in another order.
export const linearCore: Extension = {
  disable: { null: ["attention", "codeText", "htmlText", "labelEnd", "setextUnderline"] },
  flow: { [DASH]: setextUnderline(DASH), [EQUALS]: setextUnderline(EQUALS) },
  text: {
    [ASTERISK]: attention,
    [UNDERSCORE]: attention,
    [BACKTICK]: codeText,
    [LESS_THAN]: htmlText,
    [RIGHT_BRACKET]: labelEnd,
  },
  insideSpan: { null: [attention] },
};
