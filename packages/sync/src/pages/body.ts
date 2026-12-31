// The text of a hosted page on this phone: its shared document, kept in the synced database and
// connected to the server, and the native view that edits it.
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import * as Y from "yjs";

import type { Collab, CollabDocStatus, CollabUser } from "../collab/collab.ts";
import type { Observable } from "../types.ts";
import { markOpen } from "./open-marks.ts";
import { createRelay, LEAVE_MS, within } from "./relay.ts";
import type { Relay, Replica, ReplicaAnswer } from "./relay.ts";
import { plainText } from "./text.ts";

// How the page's changes travel. Whatever it says, what is typed is kept on this phone.
export type BodySync = Exclude<CollabDocStatus, "loading" | "unavailable">;

export type HostedBodyStatus =
  | { kind: "loading" }
  // The text has never been on this phone, and the server cannot be reached.
  | { kind: "offline" }
  // The page was made here with text, and the server has not given that back as a shared page yet.
  | { kind: "unsent" }
  // The text is here and may be edited: a view can be attached.
  | { kind: "ready"; sync: BodySync }
  // The same, to read. `access`: this person may not edit it; `trash`: nobody can, it is in the
  // trash; `unsupported`: it has something this version cannot show, named in `detail`. `unsent`:
  // what was written here before that never reached the server, and now cannot (`text`).
  | { kind: "read-only"; reason: "access" | "trash"; sync: BodySync; unsent: boolean }
  | { kind: "read-only"; reason: "unsupported"; detail: string; sync: BodySync }
  // `unsent`: what was written here never reached the server and is kept (`keptTexts`).
  | { kind: "gone"; reason: "no-access" | "deleted"; unsent: boolean }
  | { kind: "error"; message: string };

export type AttachedView = {
  // The `onYjs` event: what the engine answered to something the person did.
  received(answer: ReplicaAnswer): void;
  // The view cannot go on. The status is an error from here to `retry`.
  failed(message: string): void;
  detach(): Promise<void>;
};

export type HostedBody = {
  readonly status: Observable<HostedBodyStatus>;
  // Binds a native view, opening its replica. Only while the status is `ready` or `read-only`;
  // one attached before is let go.
  attach(replica: Replica): AttachedView;
  // After a view failed: the status is what it was before, and a view can be attached again.
  retry(): void;
  // The page's words as this phone has them.
  text(): string;
  // Resolves when everything the view holds is stored on this phone, or it does not answer.
  flush(): Promise<void>;
  close(): Promise<void>;
};

const readsOnly = (level: string | null | undefined) => level === "view" || level === "comment";

export function openHostedBody(options: {
  documentId: string;
  collab: Collab;
  store: Pick<Store, "live"> & { yjs?: Pick<Store["yjs"], "load"> };
  user: CollabUser;
}): HostedBody {
  const { collab, documentId } = options;
  markOpen(documentId, "body");
  const doc = collab.open(documentId);
  // The replica is this person to the others; this document must not show them a second time.
  doc.awareness.setLocalState(null);
  // Read beside the document's own reading, for the first view.
  let stored = options.store.yjs?.load(documentId);
  stored?.catch(() => {});
  const access = options.store.live(queries.myAccess(documentId));
  // The server never sends a page's Markdown: what is there was made here.
  const made = options.store.live(queries.getDoc(documentId));

  let relay: Relay | null = null;
  // The local copy could not be read.
  let unreadable: string | null = null;
  // Why the last view stopped. It stays when that view goes, or a view that always fails would be
  // made again and again.
  let failure: string | null = null;
  // The text was here once. A page made here has no body from the server when its access row comes,
  // and must not go from under the person writing on it.
  let here = false;
  let closed = false;
  let closing: Promise<void> | null = null;
  let status: HostedBodyStatus = { kind: "loading" };
  const listeners = new Set<(status: HostedBodyStatus) => void>();

  function derive(): HostedBodyStatus {
    const { status: at, reason, readOnly, level, keptUnsent, unsent } = doc.state.get();
    if (at === "unavailable") {
      const why = reason === "deleted" ? "deleted" : "no-access";
      return { kind: "gone", reason: why, unsent: keptUnsent };
    }
    if (unreadable !== null) return { kind: "error", message: unreadable };
    if (failure !== null) return { kind: "error", message: failure };
    const held = relay?.state();
    const row = access.state.data[0];
    if (at === "loading" || access.state.isLoading || made.state.isLoading)
      return { kind: "loading" };
    // An empty document may only mean that nothing has arrived. A page without an access row has
    // not reached the server yet: it was made here, and is empty unless it was made with text.
    const isMadeWithText = Boolean(made.state.data[0]?.body?.markdown.trim());
    here ||= doc.hasBody() || (row !== undefined && !row.level && !isMadeWithText);
    if (!here) {
      if (isMadeWithText) return { kind: "unsent" };
      const { connection } = collab.status.get();
      const cut = connection === "offline" || connection === "auth-expired";
      // Each retry is a moment of "connecting".
      return cut || (status.kind === "offline" && connection !== "connected")
        ? { kind: "offline" }
        : { kind: "loading" };
    }
    if (held?.kind === "open" && held.unsupported !== null) {
      return { kind: "read-only", reason: "unsupported", detail: held.unsupported, sync: at };
    }
    // The connection hears of a change before the access row has synced down.
    if (readsOnly(level) || (level === null && readsOnly(row?.level))) {
      return { kind: "read-only", reason: "access", sync: at, unsent };
    }
    if (readOnly) return { kind: "read-only", reason: "trash", sync: at, unsent };
    return { kind: "ready", sync: at };
  }

  const mayEdit = () => {
    const { readOnly, level } = doc.state.get();
    return !readOnly && !readsOnly(level ?? access.state.data[0]?.level);
  };

  function update() {
    if (closed) return;
    const next = derive();
    relay?.setEditable(mayEdit());
    if (next.kind === "gone" && relay) {
      const left = relay;
      relay = null;
      // What it still holds is kept with the rest that was not sent.
      void left.close();
    }
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    const wasSynced = "sync" in status && status.sync === "synced";
    if (status.kind === "loading" && "sync" in next) markOpen(documentId, "text");
    status = next;
    if (!wasSynced && "sync" in next && next.sync === "synced") relay?.announce();
    for (const listener of [...listeners]) listener(next);
  }

  const offs = [
    doc.state.subscribe(update),
    access.subscribe(update),
    made.subscribe(update),
    collab.status.subscribe(update),
  ];
  doc.loaded.then(
    () => markOpen(documentId, "stored"),
    () => {
      unreadable = "The copy of this page on this phone could not be read";
      update();
    },
  );
  void doc.body.then(update);
  update();

  const flush = async () => {
    if (relay) await within(LEAVE_MS, relay.flush());
    await collab.flush();
  };

  return {
    status: {
      get: () => status,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    attach(replica) {
      if (closed || !(status.kind === "ready" || status.kind === "read-only")) {
        throw new Error(`The text of this page cannot be opened now (${status.kind})`);
      }
      markOpen(documentId, "attached");
      void relay?.close();
      const attached = createRelay({
        ydoc: doc.ydoc,
        awareness: doc.awareness,
        user: options.user,
        replica,
        editable: mayEdit(),
        stored,
        onChange() {
          const state = attached.state();
          if (relay === attached && state.kind === "failed") failure = state.message;
          update();
        },
      });
      stored = undefined;
      relay = attached;
      update();
      return {
        received: (answer) => attached.received(answer),
        failed: (message) => attached.failed(message),
        async detach() {
          await attached.close();
          if (relay === attached) relay = null;
          update();
        },
      };
    },
    retry() {
      failure = null;
      update();
    },
    text: () => plainText([Y.encodeStateAsUpdate(doc.ydoc)]),
    flush,
    close() {
      // From here on nobody hears that it can be shown: a view attached meanwhile would never be closed.
      closed = true;
      closing ??= (async () => {
        await relay?.close();
        await collab.flush();
        relay = null;
        for (const off of offs) off();
        listeners.clear();
        void access.close();
        void made.close();
        doc.release();
      })();
      return closing;
    },
  };
}
