// A page open on a device, as each kind of app has it: the web's editor on the shared document itself,
// the phone's in a native view with a document of its own that reaches the core through the relay.
import type { Store } from "@lydie/store";
import * as Y from "yjs";

import type { Collab, CollabUser } from "../src/collab/collab.ts";
import { openHostedBody } from "../src/pages/index.ts";
import type { AttachedView, Replica, ReplicaAnswer } from "../src/pages/index.ts";
import { Typist } from "./typist.ts";
import type { EditorKind } from "./typist.ts";
import type { World } from "./world.ts";

export type OpenPage = {
  // Nobody writes on a page whose text may only not have come yet: resolves when it is here or cannot come.
  readonly body: Promise<unknown>;
  hasBody(): boolean;
  isEditable(): boolean;
  // `accepted` is called when the core has the text.
  type(text: string, at: number, onNewLine: boolean, accepted: () => void): void;
  remove(text: string): boolean;
  flush(): Promise<void>;
  close(): Promise<void>;
};

export async function openOnWeb(collab: Collab, id: string, editor: EditorKind): Promise<OpenPage> {
  const doc = collab.open(id);
  let typist: Typist | null = null;
  await doc.loaded.catch(() => {});
  return {
    body: doc.body,
    hasBody: () => doc.hasBody(),
    isEditable() {
      const { readOnly, status } = doc.state.get();
      return (
        !readOnly && status !== "unavailable" && status !== "loading" && typist?.fits !== false
      );
    },
    type(text, at, onNewLine, accepted) {
      typist ??= new Typist(doc.ydoc, editor);
      typist.type(text, at, onNewLine);
      accepted();
    },
    remove: (text) => typist?.remove(text) ?? false,
    flush: async () => {},
    async close() {
      typist?.destroy();
      doc.release();
    },
  };
}

const FROM_CORE = Symbol("core");

export async function openOnPhone(
  world: World,
  options: { documentId: string; collab: Collab; store: Store; user: CollabUser },
): Promise<OpenPage> {
  const body = openHostedBody(options);
  const process = world.owner;
  let view: AttachedView | null = null;
  let doc = new Y.Doc();
  let typist: Typist | null = null;
  let isEditable = false;
  let typed: Uint8Array[] = [];

  // Between the view and the core everything takes a moment, and stays in order.
  let last = 0;
  const cross = (run: () => void) => {
    last = Math.max(last, world.now + world.random(`bridge ${process?.name}`).between(0, 3));
    world.schedule(last - world.now, run, "io", process);
  };
  const ask = <T>(run: () => T) =>
    new Promise<T>((resolve, reject) =>
      cross(() => {
        try {
          const answer = run();
          cross(() => resolve(answer));
        } catch (error) {
          reject(error as Error);
        }
      }),
    );
  const answer = (): ReplicaAnswer => ({
    yjs: typed.splice(0).map((update) => update.toBase64()),
    awareness: [],
    editable: isEditable,
    reason: null,
    gap: doc.store.pendingStructs !== null,
  });
  const take = (updates: readonly string[]) => {
    for (const update of updates) Y.applyUpdate(doc, Uint8Array.fromBase64(update), FROM_CORE);
  };
  const replica: Replica = {
    open: ({ state, updates, editable }) =>
      ask(() => {
        typist?.destroy();
        typist = null;
        doc = new Y.Doc();
        typed = [];
        take(updates ?? [state!]);
        doc.on("update", (update: Uint8Array, origin: unknown) => {
          if (origin !== FROM_CORE) typed.push(update);
        });
        isEditable = editable;
        return answer();
      }),
    applyUpdates: (updates) =>
      ask(() => {
        take(updates);
        return answer();
      }),
    applyAwareness: () => ask(answer),
    tick: () => ask(answer),
    stateVector: () => ask(() => Y.encodeStateVector(doc).toBase64()),
    state: (vector) =>
      ask(() => Y.encodeStateAsUpdate(doc, Uint8Array.fromBase64(vector)).toBase64()),
    close: () =>
      ask(() => {
        isEditable = false;
        return answer();
      }),
  };

  let isHere = () => {};
  const here = new Promise<void>((resolve) => (isHere = resolve));
  const look = () => {
    const { kind } = body.status.get();
    if (kind === "gone") view = null;
    if (kind !== "loading" && kind !== "offline") isHere();
    if (!view && (kind === "ready" || kind === "read-only")) view = body.attach(replica);
  };
  body.status.subscribe(look);
  look();
  return {
    body: here.then(() => ask(() => {})),
    hasBody: () => body.status.get().kind === "ready" && isEditable,
    isEditable: () => body.status.get().kind === "ready" && isEditable && typist?.fits !== false,
    type(text, at, onNewLine, accepted) {
      typist ??= new Typist(doc, "phone");
      typist.type(text, at, onNewLine);
      const heard = answer();
      cross(() => {
        view?.received(heard);
        accepted();
      });
    },
    remove(text) {
      if (!typist?.remove(text)) return false;
      const heard = answer();
      cross(() => view?.received(heard));
      return true;
    },
    flush: () => body.flush(),
    async close() {
      await body.close();
      typist?.destroy();
    },
  };
}
