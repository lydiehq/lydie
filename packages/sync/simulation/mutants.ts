import type { FACTS } from "./facts.ts";

// Bugs made on purpose: each must break the fact it is for (gate.ts). `file` from packages/.
export type Mutant = { fact: keyof typeof FACTS; file: string; find: string; replace: string };

export const mutants: Record<string, Mutant> = {
  "a queue counted, not looked at": {
    fact: "sent",
    file: "sync/src/sync.ts",
    find: "if (isNew) pump(run);",
    replace: "",
  },
  "text refused in the trash is not sent again": {
    fact: "sent",
    file: "sync/src/collab/collab.ts",
    find: "if (wasReadOnly && !message.readOnly && entry.dirty) provider.forceSync();",
    replace: "",
  },
  "a connection that dies as it opens is trusted": {
    fact: "sent",
    file: "sync/src/collab/collab.ts",
    find: 'if (s === "connected") created.lastMessageReceived = Date.now();',
    replace: "",
  },
  "text of a closed page waits": {
    fact: "sent",
    file: "sync/src/hosted.ts",
    find: "        pushPendingWhenSynced(collab, synced),\n",
    replace: "",
  },
  "others' rows wait behind what was sent": {
    fact: "sent",
    file: "sync/src/connector.ts",
    find: "await batch.complete();",
    replace: "",
  },
  "the server's text is not taken": {
    fact: "together",
    file: "sync/src/collab/collab.ts",
    find: "document: entry.ydoc,",
    replace: "document: new Y.Doc(),",
  },
  "the web's editor joins two texts": {
    fact: "kept",
    file: "editor/src/extensions/shared-content.ts",
    find: "        keepTextsApart(binding);\n",
    replace: "",
  },
  "the phone's editor joins two texts": {
    fact: "kept",
    file: "plume-yjs/src/binding.ts",
    find: "  readonly deferTextMerge = () => {};\n",
    replace: "",
  },
  "typing is written late": {
    fact: "kept",
    file: "sync/src/collab/collab.ts",
    find: "const flushMs = options.flushMs ?? 500;",
    replace: "const flushMs = 8000;",
  },
  "a page that closes lets go of what the disk refused": {
    fact: "kept",
    file: "sync/src/collab/collab.ts",
    find: "const isOnlyHere = () => entry.behind && entry.dirty && !entry.dropped;",
    replace: "const isOnlyHere = () => false;",
  },
  "changes leave the queue before the server has them": {
    fact: "kept",
    file: "sync/src/upload.ts",
    find: "const results = await sendWithRetry(batch, signal);",
    replace:
      "await options.oplog.remove(batch.map(({ id }) => id)); const results = await sendWithRetry(batch, signal);",
  },
  "a refusal is not told": {
    fact: "once",
    file: "sync/src/upload.ts",
    find: "if (outcome.rejected.length > 0) await options.onRejected?.(outcome.rejected);",
    replace: "",
  },
  "an undo puts a value over a newer one": {
    fact: "undo",
    file: "runtime/src/undo-guard.ts",
    find: "if (known === undefined || !isLeft(known, place, was, since)) refuse();",
    replace: "",
  },
  "a database that could not open keeps its timer": {
    fact: "closed",
    file: "store/src/store.ts",
    find: "parts.triggersImpl?.dispose();",
    replace: "",
  },
  "the socket stays open": {
    fact: "closed",
    file: "sync/src/collab/collab.ts",
    find: "        socket?.destroy();\n",
    replace: "",
  },
  "the database stays open": {
    fact: "closed",
    file: "sync/src/hosted.ts",
    find: "closing = stopParts().finally(() => store.close());",
    replace: "closing = stopParts();",
  },
  "an expired token is used until it is refused, and that is told": {
    fact: "calm",
    file: "sync/src/sync.ts",
    find: 'if (facts.session === "signed-in") download.see(store.db.currentStatus);',
    replace: "",
  },
  "a refused token waits for PowerSync's next try": {
    fact: "calm",
    file: "sync/src/download.ts",
    find: "const TRIES = 2;",
    replace: "const TRIES = 1;",
  },
  "a change is not stored for an error": {
    fact: "heard",
    file: "sync/src/collab/collab.ts",
    find: "entry.unwritten.push(update);",
    replace: 'if (local) throw new Error("planted"); entry.unwritten.push(update);',
  },
  "a change does not reach the native view for an error": {
    fact: "heard",
    file: "sync/src/pages/relay.ts",
    find: "      updates.push(update);",
    replace: '      throw new Error("planted");',
  },
  "a failed push is nobody's": {
    fact: "heard",
    file: "sync/src/hosted.ts",
    find: "void collab?.pushPending().catch(() => {});",
    replace:
      "void collab?.pushPending(1).then(({ pending }) => { if (pending.length) throw new Error(pending[0]); });",
  },
};
