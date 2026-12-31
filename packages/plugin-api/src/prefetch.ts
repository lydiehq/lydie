// Opening a page before it is asked for: a row under the pointer starts the live queries its page
// reads, so they hold their results when the view mounts and the page paints whole in one frame.
// Nothing is kept here: a query that loses its last subscriber keeps running for the backend's
// linger (10 s), which is the window a press has to follow in.
import { FIRST_WINDOW, pageRowViewParams, queriedGroups } from "@lydie/contract/collection";
import { collaborationLoaded, loadCollaboration } from "@lydie/editor";
import { useEffect, useRef } from "react";

import type { Backend, LiveParams, LiveQueryName } from "./backend.ts";
import type { CollabApi } from "./hosted.ts";
import { settled } from "./live-settled.ts";
import { useApp, useBackend } from "./react.tsx";

// How long the pointer rests on a row before its page is fetched: crossing the tree fetches nothing.
const REST_MS = 60;
const MAX_EMBEDS = 8;

type Waiting = void | Promise<void>;

// Starts the query; with nobody else reading it, it runs for the linger.
function warm<N extends LiveQueryName>(backend: Backend, name: N, params: LiveParams<N>) {
  const handle = backend.live(name, params);
  handle.subscribe(() => {})();
  return handle;
}

function all(parts: Waiting[]): Waiting {
  const waiting = parts.filter((part) => part !== undefined);
  if (waiting.length > 0) return Promise.all(waiting).then(() => {});
}

// The collection a page is a row of, then what the properties panel reads for such a page: the
// collection's own page, and the view with the page's computed values (relation titles, rollups,
// formulas).
function collection(backend: Backend, id: string, doc: { id: string }): Waiting {
  const definition = warm(backend, "database.get", { id });
  const next = (): Waiting => {
    const found = definition.getSnapshot().data[0];
    if (!found) return;
    const params = pageRowViewParams(found, doc);
    return all([
      settled(warm(backend, "doc.get", { id })),
      params ? settled(warm(backend, "database.view", params)) : undefined,
    ]);
  };
  const waiting = settled(definition);
  return waiting ? waiting.then(next) : next();
}

// The page as a collection: what it is, then the first rows of its first view. A view with changes of
// this device's own, or another one picked in the tab, asks for its rows when it opens.
function ownRows(backend: Backend, id: string): Waiting {
  const definition = warm(backend, "database.get", { id });
  const next = (): Waiting => {
    const view = definition.getSnapshot().data[0]?.views[0];
    if (view?.type !== "table" && view?.type !== "list") return;
    // As `DatabaseScreen` asks for them.
    const params = {
      databaseId: id,
      viewId: view.id,
      view: { config: queriedGroups(view, true) },
      window: FIRST_WINDOW,
    };
    return settled(warm(backend, "database.view", params));
  };
  const waiting = settled(definition);
  return waiting ? waiting.then(next) : next();
}

// The page's own row, then the collection it is in.
function ownRow(backend: Backend, id: string): Waiting {
  const row = warm(backend, "doc.get", { id });
  const next = (): Waiting => {
    const doc = row.getSnapshot().data[0]?.document;
    if (doc?.parentId) return collection(backend, doc.parentId, doc);
  };
  const waiting = settled(row);
  return waiting ? waiting.then(next) : next();
}

// The page's links, then the pages it embeds (`![[page]]` draws their bodies in place).
function embedded(backend: Backend, id: string): Waiting {
  const links = warm(backend, "doc.links", { id });
  const next = (): Waiting =>
    all(
      links
        .getSnapshot()
        .data.filter((link) => link.kind === "embed" && link.target)
        .slice(0, MAX_EMBEDS)
        .map((link) =>
          settled(warm(backend, "doc.get", { id: link.target!.id, includeBody: true })),
        ),
    );
  const waiting = settled(links);
  return waiting ? waiting.then(next) : next();
}

// A hosted page's body is a collaborative document, not a row: it is read from this device's copy
// and, when there is none, fetched from the server. Started at once; waited for only when the
// server has the page (this person's access to it has synced down), since a page just made here
// has nothing to wait for. The editor's collaboration code (a chunk of its own) comes along.
function collaborative(backend: Backend, id: string, collab: CollabApi): Waiting {
  const arriving = collab.prefetch?.(id);
  const code = collaborationLoaded() ? undefined : loadCollaboration().then(noop, noop);
  const access = warm(backend, "doc.access", { id });
  const next = (): Waiting => (access.getSnapshot().data[0]?.level ? arriving : undefined);
  const waiting = arriving ? settled(access) : undefined;
  return all([code, waiting ? waiting.then(next) : next()]);
}

const noop = () => {};

// Starts what the document view and its slots read for `id`: the body, the page's own row (icon,
// cover, properties), its collection and its row there, its own rows when it is a collection, its links, the pages it embeds and the
// pages above it; with `collab` (a hosted window's `app.services.collab`) the collaborative body
// too. Returns nothing when all of it is already here, else a promise for when it is
// (the doc view's `ViewDef.preload`). View windows linger only 1 s, so a slow click after a hover
// may find the row's view gone: the press starts it again and `preload` waits for it.
export function prefetchDoc(backend: Backend, id: string, collab?: CollabApi | null): Waiting {
  return all([
    collab ? collaborative(backend, id, collab) : undefined,
    settled(warm(backend, "doc.get", { id, includeBody: true })),
    ownRows(backend, id),
    embedded(backend, id),
    backend.info.mode === "synced" ? settled(warm(backend, "doc.access", { id })) : undefined,
    ownRow(backend, id),
    settled(warm(backend, "doc.ancestors", { id })),
  ]);
}

// Handlers for whatever opens a document on click: fetches its page once the pointer rests on it,
// and at the latest on the press (a click is some 100 ms after it). Mouse events, so they sit
// beside a hover card's pointer handlers.
export function useDocPrefetch(id: string | null): {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onMouseDown: () => void;
} {
  const backend = useBackend();
  const collab = useApp().services?.collab ?? null;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  return {
    onMouseEnter: () => {
      cancel();
      if (id) timer.current = setTimeout(() => void prefetchDoc(backend, id, collab), REST_MS);
    },
    onMouseLeave: cancel,
    onMouseDown: () => {
      cancel();
      if (id) void prefetchDoc(backend, id, collab);
    },
  };
}
