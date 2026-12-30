import { createHostParts, Session, undoable } from "@lydie/plume";
import type { DecorationInput, FindRequest, Intent, Preset, Update } from "@lydie/plume";
import type { Schema } from "prosemirror-model";
import { Step } from "prosemirror-transform";
import * as Y from "yjs";

import { ReplicaAwareness } from "./awareness";
import { decodeBase64, encodeBase64 } from "./base64";
import { collaborate, updatesMissing, YBinding } from "./binding";
import type { CaretUser, Fit } from "./binding";
// The engine for a host in another language, with pages bound to Yjs: a replica of the page's
// Y.Doc lives here, and only updates cross, as base64. The embedder needs no Yjs of its own on
// this side, and must give this script randomness (globals.ts).
import { requireRandom } from "./globals";

export type YjsState = {
  // The page's whole state as a base64 Yjs update. Without one, an empty page.
  state?: string;
  // More of it: updates as they were stored, applied after `state` as one change. An app that keeps
  // a page as a log of updates passes that here instead of loading the page to encode it.
  updates?: string[];
  // The update format `state` is in (`encodeStateAsUpdate` or `encodeStateAsUpdateV2`); `updates`
  // are V1.
  version?: 1 | 2;
  // The name of the page's Y.XmlFragment. Default "default", as Hocuspocus and TipTap have it.
  fragment?: string;
};

export type YjsConfig = YjsState & {
  mac?: boolean;
  // Who this person is to the others: `name` and `color` are what a caret shows.
  user?: CaretUser;
  // False for a page the person may only read.
  editable?: boolean;
  // `HostConfig`'s.
  placeholder?: string;
  first?: number;
  // Whether the person is editing from the start; others see a caret only while they are.
  // Default false: say so with `setFocused` when the text view begins and ends editing.
  focused?: boolean;
};

// Why a page that was opened to be edited cannot be, for a program: `reason` says it to a person, and its
// words may change. SPEC.md lists them (packages/plume, "Shared pages: why one is read-only").
export type LockCode =
  // It holds something the schema has no place for. Ends when it fits.
  | "does-not-fit"
  // It does not fit, and updates it builds on are missing: `reason` is null. Ends with either.
  | "updates-missing"
  // Reading it altered it. For good: nothing this side holds may be written.
  | "changed-by-reading";

export type YjsCheck = { ok: true } | { ok: false; reason: string; code: LockCode };

// What every answer about a Yjs page carries beside the engine's own fields.
export type YjsOutput = {
  // This side's changes since the last answer, as base64 updates (V1), in order.
  yjs: string[];
  // This person's presence when it changed, as a base64 awareness update.
  awareness: string[];
  editable: boolean;
  // Why a page is read-only although it was opened to be edited: it holds content this version's
  // schema has no place for. It can be edited again, and this is null, as soon as it fits.
  reason: string | null;
  code: LockCode | null;
  // An update arrived that builds on one this side never got; its content waits. Send
  // `applyUpdate` the difference to `stateVector`, or the whole state. A page that does not fit
  // meanwhile is read-only without a `reason`: the missing one may put it right.
  gap: boolean;
};

const REMOTE = Symbol("from the embedder");
const CHANGED = "reading the page changed it";
const MISSING = "updates the page builds on are missing";

type Page = {
  doc: Y.Doc;
  session: Session;
  binding: YBinding;
  awareness: ReplicaAwareness;
  updates: string[];
  // What this side changed that left the page unfit (an undo): sent once it fits.
  withheld: string[];
  reason: string | null;
  code: LockCode | null;
};

type Listener = (id: number, base64: string) => void;

export function createCollabHost(own: { schema: Schema; preset: Preset }) {
  const { schema, preset } = own;
  const { host: plain, add } = createHostParts(own);
  const pages = new Map<number, Page>();

  const page = (id: number) => {
    const found = pages.get(id);
    if (!found) throw new Error(`plume-yjs: no Yjs page ${id}`);
    return found;
  };

  const answer = (id: number, held: Page, body: object): string => {
    const yjs = held.updates.splice(0);
    const local = held.awareness.takeLocal();
    const awareness = local ? [encodeBase64(local)] : [];
    const output: YjsOutput = {
      yjs,
      awareness,
      editable: held.session.editable,
      reason: held.reason,
      code: held.code,
      gap: updatesMissing(held.doc),
    };
    const json = JSON.stringify({ ...body, ...output });
    // Once the answer is made: a listener may call the host again.
    for (const update of yjs) host.onUpdate?.(id, update);
    for (const update of awareness) host.onAwareness?.(id, update);
    return json;
  };

  const apply = (id: number, updates: readonly string[]): string => {
    const held = page(id);
    const decoded = updates.map(decodeBase64);
    const update = held.session.batch(() => {
      held.doc.transact(() => {
        for (const bytes of decoded) Y.applyUpdate(held.doc, bytes, REMOTE);
        takeWaiting(held.doc);
      }, REMOTE);
    });
    return answer(id, held, update);
  };

  // A change to the document that comes neither from the person nor through Yjs is written to it.
  const writable = (id: number) => {
    const held = page(id);
    if (!held.session.editable) throw new Error("plume-yjs: the page is read-only");
    return held;
  };

  const host = {
    ...plain,
    // Called with each update an answer carries, for an embedder that prefers to be told. They
    // are the same updates: use one or the other. Must not throw.
    onUpdate: null as Listener | null,
    onAwareness: null as Listener | null,

    // Opens a page from its Yjs state: `{ id, ...snapshot }` and `YjsOutput`. A page that holds
    // something the schema has no place for opens read-only until it fits, one that reading it
    // changed for good, with the `reason`.
    openYjs(json: string): string {
      requireRandom();
      const config = JSON.parse(json) as YjsConfig;
      const { doc, fragment } = replica(config);
      const awareness = new ReplicaAwareness(doc.clientID);
      let changed = false;
      let fit: Fit = { fits: true };
      let held: Page | null = null;
      const fitted = (page: Page) => {
        page.reason = changed ? CHANGED : fit.fits ? null : fit.reason;
        page.code = codeOf(changed, fit);
        const editable = config.editable !== false && !changed && fit.fits;
        page.session.setEditable(editable);
        if (editable) page.updates.push(...page.withheld.splice(0));
      };
      const change = () => (changed = true);
      doc.on("update", change);
      const { session, binding } = collaborate(
        {
          ...preset,
          schema,
          mac: config.mac,
          editable: config.editable,
          placeholder: config.placeholder,
        },
        fragment,
        {
          awareness,
          user: config.user,
          focused: config.focused === true,
          carets: true,
          onFit(next) {
            fit = next;
            if (held) fitted(held);
          },
        },
      );
      doc.off("update", change);
      held = {
        doc,
        session,
        binding,
        awareness,
        updates: [],
        withheld: [],
        reason: null,
        code: null,
      };
      fitted(held);
      const { updates, withheld } = held;
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin !== REMOTE) (session.editable ? updates : withheld).push(encodeBase64(update));
      });
      const id = add(session);
      pages.set(id, held);
      return answer(id, held, { id, ...session.snapshot(config.first) });
    },
    // Whether a page can be edited here without losing any of it, before opening it. `openYjs`
    // asks the same itself.
    checkYjs(json: string): string {
      requireRandom();
      const { doc, fragment } = replica(JSON.parse(json) as YjsState);
      const before = Y.encodeStateVector(doc).length;
      let changed = false;
      let fit: Fit = { fits: true };
      const binding = new YBinding(fragment, { onFit: (next) => (fit = next) });
      doc.on("update", () => (changed = true));
      binding.initialDoc(schema);
      if (Y.encodeStateVector(doc).length !== before) changed = true;
      const check = checked(changed, fit);
      doc.destroy();
      return JSON.stringify(check);
    },
    // An update from the other replica: an Update for the view, one for all it changed.
    applyUpdate(id: number, base64: string): string {
      return apply(id, [base64]);
    },
    // Several at once (a JSON array), as after being offline: still one Update.
    applyUpdates(id: number, json: string): string {
      return apply(id, JSON.parse(json) as string[]);
    },
    // An awareness update: the others' carets, as decorations of the group "presence".
    applyAwareness(id: number, base64: string): string {
      const held = page(id);
      const bytes = decodeBase64(base64);
      return answer(
        id,
        held,
        held.session.batch(() => held.awareness.apply(bytes)),
      );
    },
    setFocused(id: number, focused: boolean): string {
      const held = page(id);
      return answer(
        id,
        held,
        held.session.batch(() => held.binding.setFocused(focused)),
      );
    },
    // To be called every 10 seconds or so while the page is open: the others forget a client that
    // is silent for 30. `now` in milliseconds, by default the clock's.
    tick(id: number, now?: number): string {
      const held = page(id);
      return answer(
        id,
        held,
        held.session.batch(() => held.awareness.tick(now)),
      );
    },
    // This replica's state as a base64 update (V1): all of it, or what a replica with the given
    // state vector lacks.
    state(id: number, vector?: string): string {
      const { doc } = page(id);
      return encodeBase64(Y.encodeStateAsUpdate(doc, vector ? decodeBase64(vector) : undefined));
    },
    stateVector(id: number): string {
      return encodeBase64(Y.encodeStateVector(page(id).doc));
    },

    dispatch(id: number, intent: string): string {
      const held = pages.get(id);
      if (!held) return plain.dispatch(id, intent);
      return answer(id, held, held.session.dispatch(JSON.parse(intent) as Intent));
    },
    snapshot(id: number): string {
      const held = pages.get(id);
      return held ? answer(id, held, held.session.snapshot()) : plain.snapshot(id);
    },
    decorate(id: number, group: string, json: string): string {
      const held = pages.get(id);
      if (!held) return plain.decorate(id, group, json);
      const decorations = JSON.parse(json) as DecorationInput[];
      return answer(id, held, held.session.setDecorations(group, decorations));
    },
    more(id: number, count?: number): string {
      const held = pages.get(id);
      return held ? answer(id, held, held.session.more(count)) : plain.more(id, count);
    },
    find(id: number, json: string): string {
      const held = pages.get(id);
      if (!held) return plain.find(id, json);
      return answer(id, held, held.session.find(JSON.parse(json) as FindRequest));
    },
    // The server makes the Markdown of a Yjs page: there is nothing to save from here.
    changes(id: number): string {
      return pages.has(id) ? "null" : plain.changes(id);
    },
    transact(id: number, steps: string, options?: string): string {
      if (!pages.has(id)) return plain.transact(id, steps, options);
      const held = writable(id);
      const tr = undoable(held.session.state.tr, options);
      for (const step of JSON.parse(steps) as unknown[]) tr.step(Step.fromJSON(schema, step));
      return answer(id, held, held.session.transact(tr));
    },
    remote(id: number, text: string): string {
      if (!pages.has(id)) return plain.remote(id, text);
      const held = writable(id);
      return answer(id, held, JSON.parse(plain.remote(id, text)) as Update);
    },
    // Ends the page. The answer's `awareness` tells the others this person left.
    close(id: number): string {
      const held = pages.get(id);
      plain.close(id);
      if (!held) return "null";
      held.binding.destroy();
      held.awareness.setLocalState(null);
      const last = answer(id, held, {});
      pages.delete(id);
      held.doc.destroy();
      return last;
    },
  };
  return host;
}

// Yjs 13.6.33 may keep updates back that it has all for, until the next one comes (yjs#851): two of them each
// wait for the other. Once more takes them.
function takeWaiting(doc: Y.Doc) {
  const { pendingStructs } = doc.store;
  if (pendingStructs) Y.applyUpdateV2(doc, pendingStructs.update, REMOTE);
}

function codeOf(changed: boolean, fit: Fit): LockCode | null {
  if (changed) return "changed-by-reading";
  if (fit.fits) return null;
  return fit.reason === null ? "updates-missing" : "does-not-fit";
}

function checked(changed: boolean, fit: Fit): YjsCheck {
  const code = codeOf(changed, fit);
  if (code === null) return { ok: true };
  const reason = changed ? CHANGED : fit.fits ? null : fit.reason;
  return { ok: false, reason: reason ?? MISSING, code };
}

function replica({ state, updates, version, fragment = "default" }: YjsState) {
  // The guid is for subdocuments and never leaves the replica; making one would ask the embedder
  // for randomness 32 times over. The client id still does, once.
  const doc = new Y.Doc({ guid: "replica" });
  doc.transact(() => {
    if (state) {
      const bytes = decodeBase64(state);
      if (version === 2) Y.applyUpdateV2(doc, bytes, REMOTE);
      else Y.applyUpdate(doc, bytes, REMOTE);
    }
    for (const update of updates ?? []) Y.applyUpdate(doc, decodeBase64(update), REMOTE);
    takeWaiting(doc);
  }, REMOTE);
  return { doc, fragment: doc.getXmlFragment(fragment) };
}
