// The private workspace on this device, over an opened store.
import { operations } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import { extract as extractMarkdown } from "@lydie/markdown";
import {
  coreHandlers,
  createGettingStarted,
  createRuntime,
  createSnapshotVersions,
  extract,
  uuid,
} from "@lydie/runtime";
import type { Blob, Runtime } from "@lydie/runtime";
import type { Store } from "@lydie/store";

// Kept in the database itself, so the id and the notes it names are never apart.
const WORKSPACE_KEY = "workspace_id";
const WELCOMED_KEY = "welcomed";

export type LocalWorkspace = {
  store: Store;
  runtime: Runtime<Operations>;
  workspaceId: string;
};

const wordsOf = (markdown: string) => extractMarkdown(markdown).words;

// The contract can be ahead of the runtime while a feature is being built.
export function handledOperations(): Operations {
  return Object.fromEntries(
    Object.entries(operations).filter(([id]) => id in coreHandlers),
  ) as unknown as Operations;
}

export async function openLocalWorkspace(store: Store, blob?: Blob): Promise<LocalWorkspace> {
  const runtime = createRuntime<Operations>({
    ...store.ports,
    registry: handledOperations(),
    ...(blob ? { blob } : {}),
    // Snapshots in the same database: there is no folder or server to keep them.
    versions: createSnapshotVersions(store.versions),
    actor: { type: "user", id: "local" },
    // The words as the app reads the page; what it links to is found without parsing.
    extract: (markdown) => ({ ...extract(markdown), words: wordsOf(markdown) }),
  });
  void store.indexPlainText(wordsOf);
  const [known, welcomed] = await Promise.all([
    store.meta.get(WORKSPACE_KEY),
    store.meta.get(WELCOMED_KEY),
  ]);
  const workspaceId = known ?? uuid();
  if (!known) await store.meta.set(WORKSPACE_KEY, workspaceId);
  if (!welcomed) {
    // Marked afterwards: the page's ids come from the workspace's, so a start that was cut short
    // is finished by the next one, without a second page.
    await runtime.transaction(
      "Getting started",
      (ops) => createGettingStarted(ops, { workspaceId, mode: "browser" }),
      { history: false, activity: false },
    );
    await store.meta.set(WELCOMED_KEY, "1");
  }
  return { store, runtime, workspaceId };
}
