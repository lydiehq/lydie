// Device-local storage of document bodies as Yjs updates, so an opened document works offline and
// an edit made offline survives a restart and syncs later. Every update (local and remote) is
// appended; `replace` compacts them into one. `dirty` marks documents with local edits the server
// has not acknowledged yet, so they can be pushed without being opened again.
export type YjsPersistence = {
  // Everything stored for a document, oldest first (apply in order; order does not matter to Yjs).
  load(docId: string): Promise<Uint8Array[]>;
  append(docId: string, update: Uint8Array): Promise<void>;
  // Replaces everything stored for the document with one merged state.
  replace(docId: string, state: Uint8Array): Promise<void>;
  // Forgets the document (access revoked, purged).
  clear(docId: string): Promise<void>;
  setDirty(docId: string, dirty: boolean): Promise<void>;
  // Documents with unacknowledged local edits.
  dirty(): Promise<string[]>;
  // Documents with anything stored.
  stored(): Promise<string[]>;
};

export function createMemoryYjsPersistence(): YjsPersistence & {
  readonly docs: Map<string, Uint8Array[]>;
} {
  const docs = new Map<string, Uint8Array[]>();
  const dirtySet = new Set<string>();
  return {
    docs,
    async load(docId) {
      return [...(docs.get(docId) ?? [])];
    },
    async append(docId, update) {
      const list = docs.get(docId) ?? [];
      list.push(update);
      docs.set(docId, list);
    },
    async replace(docId, state) {
      docs.set(docId, [state]);
    },
    async clear(docId) {
      docs.delete(docId);
      dirtySet.delete(docId);
    },
    async setDirty(docId, dirty) {
      if (dirty) dirtySet.add(docId);
      else dirtySet.delete(docId);
    },
    async dirty() {
      return [...dirtySet];
    },
    async stored() {
      return [...new Set([...docs.keys(), ...dirtySet])];
    },
  };
}
