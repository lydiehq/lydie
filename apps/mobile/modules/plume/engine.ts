// The engine's bundle for this app: Plume with Lydie's schema, as one script the native view runs
// in JavaScriptCore. Built by `bun run build:plume` into ios/plume-engine.js; the iOS proof
// (packages/plume/native/ios) bundles this file too.
//
// `PLUME_TABLES` (a `bun build --define`) chooses how tables reach the view: "grid" (cells as
// blocks, edited in place) unless it is "object" (one read-only object, cells edited in a sheet).
import { schema } from "@lydie/markdown";
import { createHost, lydiePreset, Session } from "@lydie/plume";
import type { SelectionRange } from "@lydie/plume";
import { htmlClipboard } from "@lydie/plume/html";

declare const PLUME_TABLES: string | undefined;
const tables = typeof PLUME_TABLES === "string" && PLUME_TABLES === "object" ? "object" : "grid";

const preset = { ...lydiePreset(schema, { mac: true, tables }), ...htmlClipboard(schema) };

// `createHost`'s calls, plus `copy`, which it does not have yet: what a copy or a cut puts on the
// pasteboard (text, the fragment and HTML). The sessions are kept here for it, so every call is
// this file's; the rest do what createHost's do.
function hostWithCopy() {
  const host = createHost({ schema, preset });
  const sessions = new Map<number, Session>();
  let next = 1;
  const get = (id: number) => {
    const session = sessions.get(id);
    if (!session) throw new Error(`plume: no session ${id}`);
    return session;
  };
  return {
    ...host,
    open(config: string): string {
      const { doc, mac } = JSON.parse(config) as { doc?: unknown; mac?: boolean };
      const session = new Session({ ...preset, schema, doc: doc ?? undefined, mac });
      const id = next++;
      sessions.set(id, session);
      return JSON.stringify({ id, ...session.snapshot() });
    },
    dispatch: (id: number, intent: string) => JSON.stringify(get(id).dispatch(JSON.parse(intent))),
    snapshot: (id: number) => JSON.stringify(get(id).snapshot()),
    decorate: (id: number, group: string, json: string) =>
      JSON.stringify(get(id).setDecorations(group, JSON.parse(json))),
    changes: (id: number) => JSON.stringify(get(id).changes()),
    document: (id: number) => JSON.stringify(get(id).state.doc.toJSON()),
    remote(id: number, text: string): string {
      const session = get(id);
      const { doc } = session.state;
      const at = doc.lastChild?.isTextblock ? doc.content.size - 1 : doc.content.size;
      return JSON.stringify(session.transact(session.state.tr.insertText(text, at)));
    },
    // `range` as a SelectionRange's JSON, or empty for the session's selection.
    copy(id: number, range: string): string {
      const parsed = range ? (JSON.parse(range) as SelectionRange) : undefined;
      return JSON.stringify(get(id).copy(parsed));
    },
    close(id: number) {
      sessions.delete(id);
    },
  };
}

(globalThis as { Plume?: unknown }).Plume = hostWithCopy();
