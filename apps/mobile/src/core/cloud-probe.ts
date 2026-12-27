// Dev builds only: an end-to-end check of the account and a hosted workspace inside the app, over
// what the tests cannot reach (SecureStore, the native database in synced mode, sync in Hermes).
// Home starts it when the bundle has EXPO_PUBLIC_CLOUD_PROBE=1, behind a check that leaves it out of
// other bundles. It signs in as the demo user and signs out at the end, so it refuses any server
// but a local one. The result goes to Documents/cloud-probe.json.
import type { Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { ApiClient, SessionState } from "@lydie/sync";
import { File, Paths } from "expo-file-system";
import type { useRouter } from "expo-router";
import { AppState } from "react-native";

import type { ProbeHooks, ProbeView } from "@/editor/plume-probe-hooks";

import { coreHost, LOCAL, openWorkspace, signOutHere } from "./core";
import type { Core } from "./core";
import { listenToMarks, markOpen } from "./open-marks";
import type { OpenStep } from "./open-marks";
import { createPage, renamePage, saveBody } from "./pages";
import { preparePage } from "./prepare-page";
import { createMobileSession, isLocalAddress } from "./session";
import { cloud } from "./session-native";

const DEMO = { email: "maya@example.com", password: "password1234", workspace: "Maya's studio" };

let started = false;

export async function runCloudProbe(router: ReturnType<typeof useRouter>): Promise<void> {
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
      error: core.tree.getSnapshot().error?.message,
    });
    if (rows().length === 0) throw new Error("Home has no pages");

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
      "a Markdown body is refused on the phone and unchanged on the server",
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

    await probeEditor(core, router, session.api, check);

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

// The native editor on a hosted page, through the hooks it gives the Plume probe too. The page is
// one of the probe's own.
async function probeEditor(
  core: Core,
  router: ReturnType<typeof useRouter>,
  api: ApiClient,
  check: (name: string, ok: boolean, detail?: unknown) => void,
) {
  const { id } = await api.post<{ id: string }>("/v1/documents", {
    workspaceId: core.workspaceId,
    parentId: null,
    teamspaceId: null,
    title: "Cloud probe",
    markdown: "First\n\nSecond\n",
  });
  let attached: ProbeView | null = null;
  const errors: string[] = [];
  const hooks: Partial<ProbeHooks> = {
    attach: (documentId, view) => {
      if (documentId === id) attached = view;
    },
    error: (message) => void errors.push(message),
  };
  const none = () => {};
  (globalThis as { __plumeProbe?: Partial<ProbeHooks> }).__plumeProbe = {
    ...{ format: none, document: none, flushed: none, timing: none, linked: none },
    ...{ typeahead: none, rows: none },
    ...hooks,
  };
  const markdown = () =>
    api
      .get<{ body: { markdown: string } | null }>(`/v1/documents/${id}?includeBody=true`)
      .then(({ body }) => body?.markdown ?? "");
  // The API's own way of writing: it goes through the shared document, as an agent's edit does.
  const edit = (oldStr: string, newStr: string) =>
    api.request("PATCH", `/v1/documents/${id}/body`, {
      body: { edits: [{ type: "replace", oldStr, newStr }] },
    });
  const settles = (condition: () => Promise<boolean>, ms = 20_000) =>
    until(condition, ms, () => "").then(
      () => true,
      () => false,
    );
  try {
    await until(
      async () => (await titleHere(core, id)) !== undefined,
      15_000,
      () => "the probe's page did not sync down",
    );
    router.push({ pathname: "/cloud/[id]", params: { id } });
    const isThere = await settles(async () => attached !== null);
    check("the native editor opens a hosted page", isThere, errors);
    if (!attached) return;
    const view: ProbeView = attached;
    const texts = async () => (await view.probe([])).texts.filter(Boolean);
    check("it shows the page's text", (await texts()).join("|") === "First|Second", await texts());

    const typed = await view.probe([
      { op: "focus" },
      { op: "caret", text: "First", at: "end" },
      { op: "press", text: " from the phone" },
    ]);
    const arrived = await settles(async () =>
      (await markdown()).startsWith("First from the phone\n"),
    );
    check("what is typed reaches the server", arrived && typed.failures.length === 0, {
      markdown: await markdown(),
      failures: typed.failures,
    });

    await edit("Second", "Second from the API");
    const shown = await settles(async () => (await texts()).includes("Second from the API"));
    const after = await view.probe([]);
    check("a change through the API appears, and the keyboard stays up", shown && after.focused, {
      texts: after.texts,
      focused: after.focused,
      mismatch: after.mismatch,
    });

    // A script that watches this file can send the app away and bring it back; without one the
    // same calls are made here, which leaves out what the system does to the socket.
    const returned = waitForReturn(20_000);
    moment("background");
    const wasAway = await returned;
    if (!wasAway) {
      await core.hosted!.pause();
      core.hosted!.resume();
    }
    await edit("Second from the API", "Second after the background");
    const back = await settles(async () => (await texts()).includes("Second after the background"));
    await view.probe([
      { op: "caret", text: "First from the phone", at: "end" },
      { op: "press", text: ", again" },
    ]);
    const sent = await settles(async () =>
      (await markdown()).startsWith("First from the phone, again\n"),
    );
    check("after the background both sides' changes arrive", back && sent, { wasAway, back, sent });

    await view.probe([
      { op: "caret", text: "Second after the background", at: "end" },
      { op: "press", text: "!" },
    ]);
    router.back();
    const left = await settles(async () => (await markdown()).includes("after the background!"));
    check("leaving the page right after typing loses nothing", left, await markdown());
    await probeEarlyTyping(core, router, api, check);
    await probeOpenTimes(core, router, api, check, 12);
    await probeOpenTimes(core, router, api, check, 1500);
    check("the native editor reported no errors", errors.length === 0, errors);
  } finally {
    delete (globalThis as { __plumeProbe?: unknown }).__plumeProbe;
    await api.request("DELETE", `/v1/documents/${id}`).catch(() => {});
  }
}

// Keys pressed from the moment a long page's view is there: none may be taken before the page is open,
// and those pressed at once after that must be kept.
async function probeEarlyTyping(
  core: Core,
  router: ReturnType<typeof useRouter>,
  api: ApiClient,
  check: (name: string, ok: boolean, detail?: unknown) => void,
) {
  const lines = Array.from({ length: 1500 }, (_, n) => `Line ${n} of a long page`);
  const { id } = await api.post<{ id: string }>("/v1/documents", {
    workspaceId: core.workspaceId,
    parentId: null,
    teamspaceId: null,
    title: "Cloud probe, long",
    markdown: `${lines.join("\n\n")}\n`,
  });
  const hooks = (globalThis as { __plumeProbe?: Partial<ProbeHooks> }).__plumeProbe!;
  const early: { blocks: number; focused: boolean; mismatch: string | null }[] = [];
  let opened: ProbeView | null = null;
  // Called as React mounts the view, which the native side knows a moment later; a view that is
  // replaced before that is never found.
  const pressEarly = async (view: Pick<ProbeView, "probe">) => {
    while (early.length === 0 && opened === null) {
      const seen = await view
        .probe([{ op: "focus" }, { op: "press", text: "early\n" }, { op: "backspace" }])
        .catch(() => null);
      if (seen) {
        early.push({ blocks: seen.texts.length, focused: seen.focused, mismatch: seen.mismatch });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    }
  };
  hooks.mounted = (documentId, view) => {
    if (documentId === id) void pressEarly(view);
  };
  hooks.attach = (documentId, view) => {
    if (documentId === id) opened = view;
  };
  const markdown = () =>
    api
      .get<{ body: { markdown: string } | null }>(`/v1/documents/${id}?includeBody=true`)
      .then(({ body }) => body?.markdown ?? "");
  try {
    await until(
      async () => (await titleHere(core, id)) !== undefined,
      15_000,
      () => "the long page did not sync down",
    );
    // Opened from its copy it would be there before the first key.
    await forgetCopy(core, id);
    router.push({ pathname: "/cloud/[id]", params: { id } });
    await until(
      () => opened !== null,
      30_000,
      () => "the long page did not open",
    );
    const view: ProbeView = opened!;
    // The page can be open before its screen is in the window, where nobody can tap it yet.
    await until(
      async () => (await view.probe([{ op: "focus" }])).focused,
      5_000,
      () => "the long page did not take the keyboard",
    );
    const typed = await view.probe([
      { op: "caret", text: "Line 0 of a long page", at: "end" },
      { op: "press", text: ", at once" },
    ]);
    check(
      "keys pressed before a hosted page is open do nothing",
      early.length > 0 &&
        early.every((seen) => seen.blocks === 0 && !seen.focused && seen.mismatch === null),
      early,
    );
    const wanted = [`${lines[0]}, at once`, ...lines.slice(1)].join("\n\n");
    let server = "";
    await until(
      async () => (server = await markdown()).trim() === wanted,
      30_000,
      () => "",
    ).catch(() => {});
    check(
      "what is typed as a long page opens reaches the server, and nothing else changes",
      server.trim() === wanted && typed.focused && typed.mismatch === null,
      { start: server.slice(0, 80), focused: typed.focused, mismatch: typed.mismatch },
    );
    router.back();
  } finally {
    delete hooks.mounted;
    await api.request("DELETE", `/v1/documents/${id}`).catch(() => {});
  }
}

// Every page is fetched ahead as it arrives: this one is to come from the server when it is opened.
async function forgetCopy({ store, hosted }: Core, id: string) {
  await until(
    async () => (await store.yjs.stored()).includes(id) && !hosted!.isHeld(id),
    20_000,
    () => "the page was not fetched ahead",
  );
  await store.yjs.clear(id);
}

// Where the time goes as a page opens: first from the server, then from its copy on this phone, once with
// the finger's head start, which must be soon enough that nothing says it is loading. Milliseconds since the first mark; `native` is what the view measured.
async function probeOpenTimes(
  core: Core,
  router: ReturnType<typeof useRouter>,
  api: ApiClient,
  check: (name: string, ok: boolean, detail?: unknown) => void,
  length: number,
) {
  const lines = Array.from({ length }, (_, n) => `Line ${n} of a page that is timed`);
  const { id } = await api.post<{ id: string }>("/v1/documents", {
    workspaceId: core.workspaceId,
    parentId: null,
    teamspaceId: null,
    title: "Cloud probe, timed",
    markdown: `${lines.join("\n\n")}\n`,
  });
  const hooks = (globalThis as { __plumeProbe?: Partial<ProbeHooks> }).__plumeProbe!;
  let view: ProbeView | null = null;
  hooks.attach = (documentId, attached) => {
    if (documentId === id) view = attached;
  };
  const run = async (pressMs: number) => {
    view = null;
    const marks: Partial<Record<OpenStep, number>> = {};
    let start: number | null = null;
    const stop = listenToMarks((documentId, step) => {
      if (documentId !== id) return;
      start ??= performance.now();
      marks[step] ??= Math.round((performance.now() - start) * 10) / 10;
    });
    try {
      if (pressMs > 0) {
        markOpen(id, "pressed");
        preparePage(core, id);
        await new Promise((resolve) => setTimeout(resolve, pressMs));
      }
      markOpen(id, "pushed");
      router.push({ pathname: "/cloud/[id]", params: { id } });
      await until(
        () => view !== null,
        30_000,
        () => "the timed page did not open",
      );
      const { timings } = await view!.probe([]);
      return { ...marks, native: timings };
    } finally {
      stop();
      router.back();
      // Until the page has been let go of, and the next opening reads its copy.
      await until(
        () => !core.hosted!.isHeld(id),
        20_000,
        () => "the timed page was not let go of",
      );
    }
  };
  try {
    await until(
      async () => (await titleHere(core, id)) !== undefined,
      15_000,
      () => "the timed page did not sync down",
    );
    await forgetCopy(core, id);
    const times = { fromServer: await run(0), fromPhone: await run(0), afterPress: await run(100) };
    // `Skeleton` waits for 150 ms.
    const shows = [times.fromPhone, times.afterPress].every(
      ({ pushed = 0, text = Infinity }) => text - pushed < 150,
    );
    check(`a page of ${length} blocks opens from its copy with no sign of loading`, shows, times);
  } finally {
    delete hooks.attach;
    await api.request("DELETE", `/v1/documents/${id}`).catch(() => {});
  }
}

function waitForReturn(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let away = false;
    const done = (returned: boolean) => {
      clearTimeout(timer);
      subscription.remove();
      resolve(returned);
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") away = true;
      else if (state === "active" && away) done(true);
    });
    const timer = setTimeout(() => done(false), ms);
  });
}

function moment(name: string) {
  const file = new File(Paths.document, "cloud-probe-moment.txt");
  if (file.exists) file.delete();
  file.write(name);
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
