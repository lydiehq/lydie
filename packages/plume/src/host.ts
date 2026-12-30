import { Schema } from "prosemirror-model";
import type { MarkSpec, NodeSpec } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { Step } from "prosemirror-transform";

import type { FindRequest } from "./find";
import { htmlClipboard } from "./html/index";
import { standardPreset } from "./preset";
import { standardSchema } from "./schema";
import { Session } from "./session";
import type { DecorationInput, Preset } from "./session";
import type { Intent, SelectionRange } from "./types";

export type HostConfig = {
  // A schema as data (no toDOM or parseDOM). Without one, `standardSchema`.
  schema?: { nodes: Record<string, NodeSpec>; marks?: Record<string, MarkSpec> };
  doc?: unknown;
  mac?: boolean;
  // False for a page the person may only read (`SessionConfig.editable`).
  editable?: boolean;
  // `SessionConfig.placeholder`.
  placeholder?: string;
  // Send only about so many blocks at first (`Session.snapshot`), then ask with `more`.
  first?: number;
};

export type TransactOptions = {
  // False: the person's undo leaves the change alone. Default true.
  undoable?: boolean;
};

export function undoable(tr: Transaction, options?: string): Transaction {
  const { undoable = true } = options ? (JSON.parse(options) as TransactOptions) : {};
  return undoable ? tr : tr.setMeta("addToHistory", false);
}

// The engine for a host in another language: strings of JSON in, strings of JSON out, and
// sessions by number. This is what a bundle puts on `globalThis.Plume`. An app with its own
// schema builds its own bundle and passes the schema and preset here.
export function createHost(own?: { schema: Schema; preset: Preset }) {
  return createHostParts(own).host;
}

// The host and its table of sessions, for a host that opens sessions its own way
// (`@lydie/plume-yjs/host`) and numbers them with these.
export function createHostParts(own?: { schema: Schema; preset: Preset }) {
  const sessions = new Map<number, Session>();
  let next = 1;
  const get = (id: number) => {
    const session = sessions.get(id);
    if (!session) throw new Error(`plume: no session ${id}`);
    return session;
  };
  const add = (session: Session) => {
    const id = next++;
    sessions.set(id, session);
    return id;
  };
  const host = {
    open(config: string): string {
      const {
        schema: spec,
        doc,
        mac,
        editable,
        placeholder,
        first,
      } = JSON.parse(config) as HostConfig;
      const schema = spec ? new Schema(spec) : (own?.schema ?? standardSchema);
      // A host has no DOM: HTML on the pasteboard is read and written by @lydie/plume/html.
      const preset =
        !spec && own
          ? own.preset
          : { ...standardPreset(schema, { mac }), ...htmlClipboard(schema) };
      const session = new Session({
        ...preset,
        schema,
        doc: doc ?? undefined,
        mac,
        editable,
        placeholder,
      });
      return JSON.stringify({ id: add(session), ...session.snapshot(first) });
    },
    dispatch(id: number, intent: string): string {
      return JSON.stringify(get(id).dispatch(JSON.parse(intent) as Intent));
    },
    snapshot(id: number): string {
      return JSON.stringify(get(id).snapshot());
    },
    // The next `count` blocks of a page opened with `first`, all without it: an Update.
    more(id: number, count?: number): string {
      return JSON.stringify(get(id).more(count));
    },
    // Find in the page: `json` is a `FindRequest`. An Update, with `find`.
    find(id: number, json: string): string {
      return JSON.stringify(get(id).find(JSON.parse(json) as FindRequest));
    },
    // The selection, or a SelectionRange, as a `Quote` for a comment on it, or null.
    quote(id: number, range?: string): string {
      const parsed = range ? (JSON.parse(range) as SelectionRange) : undefined;
      return JSON.stringify(get(id).quote(parsed));
    },
    // Replaces one group of decorations: `json` is an array of `DecorationInput`.
    decorate(id: number, group: string, json: string): string {
      return JSON.stringify(get(id).setDecorations(group, JSON.parse(json) as DecorationInput[]));
    },
    // The top-level nodes that changed since the last call, for saving only those (`Changes`,
    // or null).
    changes(id: number): string {
      return JSON.stringify(get(id).changes());
    },
    // The document as ProseMirror JSON, for saving and for checking a view against.
    document(id: number): string {
      return JSON.stringify(get(id).state.doc.toJSON());
    },
    // ProseMirror steps (an array of their JSON) made elsewhere, applied as a collaborator's
    // change: what the conformance scripts' `remote` steps send. The person's undo takes them back
    // too, unless `options` (`TransactOptions` as JSON) says `undoable: false`.
    transact(id: number, steps: string, options?: string): string {
      const session = get(id);
      const tr = undoable(session.state.tr, options);
      for (const step of JSON.parse(steps) as unknown[])
        tr.step(Step.fromJSON(tr.doc.type.schema, step));
      return JSON.stringify(session.transact(tr));
    },
    // Text arriving from elsewhere at the end of the document, as a collaborator's would.
    remote(id: number, text: string): string {
      const session = get(id);
      const { doc } = session.state;
      const at = doc.lastChild?.isTextblock ? doc.content.size - 1 : doc.content.size;
      return JSON.stringify(session.transact(session.state.tr.insertText(text, at)));
    },
    // What a copy or a cut puts on the pasteboard: `{ text, fragment, html }` (`html` when the
    // preset writes HTML). `range` is a SelectionRange's JSON; without it, the selection.
    copy(id: number, range?: string): string {
      const parsed = range ? (JSON.parse(range) as SelectionRange) : undefined;
      return JSON.stringify(get(id).copy(parsed));
    },
    close(id: number) {
      sessions.delete(id);
    },
  };
  return { host, add, get };
}
