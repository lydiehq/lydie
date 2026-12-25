// Dev builds only: an end-to-end check of the account and a hosted workspace inside the app, over
// what the tests cannot reach (SecureStore, the native database in synced mode, sync in Hermes).
// Home starts it when the bundle has EXPO_PUBLIC_CLOUD_PROBE=1, behind a check that leaves it out of
// other bundles. It signs in as the demo user and signs out at the end, so it refuses any server
// but a local one. The result goes to Documents/cloud-probe.json.
import type { Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { SessionState } from "@lydie/sync";
import { File, Paths } from "expo-file-system";

import { coreHost, LOCAL, openWorkspace, signOutHere } from "./core";
import type { Core } from "./core";
import { createPage, renamePage, saveBody } from "./pages";
import { createMobileSession, isLocalAddress } from "./session";
import { cloud } from "./session-native";

const DEMO = { email: "maya@example.com", password: "password1234", workspace: "Maya's studio" };

let started = false;

export async function runCloudProbe(): Promise<void> {
  // Home is made again each time the workspace changes.
  if (started) return;
  started = true;
  const steps: { name: string; ok: boolean; detail: string; ms: number }[] = [];
  let last = Date.now();
  const check = (name: string, ok: boolean, detail: unknown = "") => {
    const now = Date.now();
    steps.push({ name, ok, detail: JSON.stringify(detail) ?? "", ms: now - last });
    last = now;
    // After every step, so a crash leaves the ones before it.
    write({ finished: false, passed: false, steps });
  };
  const address = cloud?.session.baseUrl ?? "";
  if (!cloud || !isLocalAddress(address)) {
    write({ finished: true, passed: false, refused: `"${address}" is not a local address`, steps });
    return;
  }
  const { session, kv } = cloud;
  // What the next launch would find: another session over the same keychain.
  const nextLaunch = (): Promise<SessionState> =>
    createMobileSession({
      baseUrl: address,
      secrets: kv,
      fetch: (input, init) => fetch(input, init),
      version: "0.0.0",
      system: "probe",
    }).load();
  const onServer = (id: string) =>
    session.api.get<{ document: Document; body: { markdown: string } | null }>(
      `/v1/documents/${id}?includeBody=true`,
    );
  const serverTitle = (id: string) =>
    onServer(id).then(
      ({ document }) => document.title,
      () => null,
    );

  try {
    await signOutHere({ discard: true });
    await session.signIn(DEMO);
    const restored = await nextLaunch();
    check("signing in is kept in the keychain", restored.status === "signed-in", restored.status);

    const workspaces = await session.workspaces();
    const chosen = workspaces.findLast((workspace) => workspace.name === DEMO.workspace);
    check("the demo workspace is listed", chosen !== undefined, workspaces.length);
    if (!chosen) throw new Error("Run the hosted core's demo seed first");

    await openWorkspace({ kind: "hosted", workspaceId: chosen.id });
    const core = opened();
    const status = core.hosted!.status;
    await until(
      () => status.get().state === "synced" && !status.get().awaitingFirstSync,
      60_000,
      () => `no first sync: ${JSON.stringify(status.get())}`,
    );
    const { entries } = await session.api.get<{ entries: { id: string }[] }>(
      `/v1/workspaces/${chosen.id}/children`,
    );
    const rows = () => core.tree.getSnapshot().rows.filter((row) => row.depth === 0);
    await until(
      () => rows().length === entries.length,
      10_000,
      () => `${rows().length} of ${entries.length} pages`,
    ).catch(() => {});
    const missing = entries.filter((entry) => !rows().some((row) => row.id === entry.id));
    check("the tree has the server's pages", rows().length > 0 && missing.length === 0, {
      rows: rows().length,
      missing: missing.length,
    });

    const page = rows()[0]!;
    const { title } = page.page;
    const before = await onServer(page.id);
    const renamed = `${title} (probe)`;
    await renamePage(core, page.id, renamed);
    await until(
      async () => (await serverTitle(page.id)) === renamed,
      15_000,
      () => "the new title did not reach the server",
    );
    check("a rename on the phone reaches the server", true, renamed);

    await session.api.post(`/v1/documents/${page.id}/rename`, { title });
    await until(
      async () => (await titleHere(core, page.id)) === title,
      15_000,
      () => "the server's title did not reach the phone",
    );
    check("a rename on the server reaches the phone", true, title);

    const refused = await saveBody(core, page.id, "probe").then(
      () => null,
      (error: Error) => error.message,
    );
    const after = await onServer(page.id);
    check(
      "a body is refused on the phone and unchanged on the server",
      refused !== null && after.body?.markdown === before.body?.markdown,
      refused,
    );

    const { id, created } = createPage(core);
    await created;
    let owner: string | null = null;
    await until(
      async () => {
        const [access] = await core.store.query(queries.myAccess(id));
        owner = access?.level ? access.privateOwnerId : null;
        return owner !== null;
      },
      15_000,
      () => "the new page is not private on the server",
    );
    check("a new page is private", owner === session.user()?.id, owner);
    await session.api.request("DELETE", `/v1/documents/${id}`);

    await openWorkspace(LOCAL);
    check("the notes on this phone open again", opened().hosted === null);
    await openWorkspace({ kind: "hosted", workspaceId: chosen.id });
    const again = opened();
    await until(
      () => again.tree.getSnapshot().rows.length > 0,
      5_000,
      () => "no pages from the database on the phone",
    );
    check("the hosted workspace opens again from the phone's database", true);

    await signOutHere({ discard: true });
    const gone = await nextLaunch();
    check(
      "signing out goes back to the notes on this phone and forgets the account",
      opened().hosted === null && gone.status === "signed-out",
      gone.status,
    );
    write({ finished: true, passed: steps.every((step) => step.ok), steps });
  } catch (error) {
    check("the probe ran to the end", false, error instanceof Error ? error.message : error);
    write({ finished: true, passed: false, steps });
  }
}

function opened(): Core {
  const state = coreHost.getSnapshot();
  if (state.kind === "open") return state.core;
  throw state.kind === "failed" ? state.error : new Error("The workspace is still opening");
}

const titleHere = async (core: Core, id: string) =>
  (await core.store.query(queries.getDoc(id)))[0]?.document.title;

// `File.write` writes over what is there without cutting it short.
function write(result: object) {
  const file = new File(Paths.document, "cloud-probe.json");
  if (file.exists) file.delete();
  file.write(JSON.stringify(result, null, 2));
}

async function until(
  condition: () => boolean | Promise<boolean>,
  ms: number,
  failure: () => string,
) {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(failure());
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
