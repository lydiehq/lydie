import { describe, expect, test } from "bun:test";

import {
  type AnyConnector,
  type Capabilities,
  ConnectorError,
  type Credentials,
  type PublishItem,
  type RemoteState,
  type Session,
  slugify,
} from "@lydie/connectors-sdk";
import { z } from "zod";

import { backoffMs, runPublication } from "./engine";
import { createMemoryHost, type MemoryHost } from "./memory";
import type { Publication, PublicationItem, Run, RunAction, RunTrigger } from "./rows";

// The engine over the memory host, against a fake destination that keeps files by path: a file
// is `# Title\n\nbody`, and its hash is its text.

type FakeOptions = { capabilities?: Partial<Capabilities>; rootIsContainer?: boolean };

function fakeDestination(options: FakeOptions = {}) {
  const files = new Map<string, string>();
  const publishes: string[][] = [];
  // The run each session was opened for.
  const openedFor: (string | undefined)[] = [];
  const proposals: PublishItem[] = [];
  const failures = { open: [] as Error[], publish: [] as Error[], unpublish: [] as Error[] };
  // Documents whose writes are made but left out of publish()'s results.
  const unconfirmed = new Set<string>();
  const capabilities: Capabilities = {
    format: "markdown",
    remoteState: true,
    pull: true,
    conflicts: "diverge",
    assets: "upload",
    unpublish: "delete",
    drafts: false,
    schedule: false,
    ...options.capabilities,
  };
  const hash = (content: string) => `h:${content}`;
  const remote = (externalId: string): RemoteState | null => {
    const content = files.get(externalId);
    if (content === undefined) return null;
    return { externalId, url: `https://dest.test/${externalId}`, hash: hash(content), content };
  };
  const session: Session = {
    fetchRemote: async ({ externalId }) => remote(externalId),
    findExisting: async (item) => remote(item.rendered.key),
    listRemote: async () => [...files.keys()].map((id) => remote(id)!),
    async publish(items) {
      publishes.push(items.map((i) => i.externalId ?? i.rendered.key));
      const failure = failures.publish.shift();
      if (failure) throw failure;
      return items.flatMap((item) => {
        const externalId = item.externalId ?? item.rendered.key;
        files.set(externalId, item.rendered.content);
        if (unconfirmed.has(item.documentId)) return [];
        return [
          {
            documentId: item.documentId,
            externalId,
            url: `https://dest.test/${externalId}`,
            remoteHash: hash(item.rendered.content),
          },
        ];
      });
    },
    async unpublish(items) {
      const failure = failures.unpublish.shift();
      if (failure) throw failure;
      for (const { externalId } of items) {
        if (capabilities.unpublish === "delete") files.delete(externalId);
        else files.set(externalId, `draft\n${files.get(externalId) ?? ""}`);
      }
    },
    ...(capabilities.conflicts === "pullRequest"
      ? {
          propose: async (item: PublishItem) => {
            proposals.push(item);
            return { url: `https://dest.test/pull/${proposals.length}`, ref: "lydie" };
          },
        }
      : {}),
    close: async () => {},
  };
  const connector: AnyConnector = {
    id: "fake",
    name: "Fake",
    description: "Files by path",
    auth: [{ type: "token", label: "Token", fields: z.record(z.string(), z.string()) }],
    settingsSchema: z.record(z.string(), z.unknown()),
    configSchema: z.record(z.string(), z.unknown()),
    capabilities,
    rateLimit: { capacity: 100, refillPerMinute: 100 },
    validate: async () => ({ account: null }),
    render: (doc) => ({
      key: `${[...doc.parentSlugs, slugify(doc.title)].join("/")}.md`,
      title: doc.title,
      payload: null,
      content: `# ${doc.title}\n\n${doc.markdown}`,
      rewrites: [],
    }),
    hash: (rendered) => hash(rendered.content),
    toSource: (content) => ({ markdown: content.replace(/^# [^\n]*\n\n/, ""), properties: null }),
    toDocument: (state) => {
      const [first = "", ...rest] = state.content.split("\n\n");
      const dirs = state.externalId.split("/").slice(0, -1);
      return {
        title: first.replace(/^# /, ""),
        markdown: rest.join("\n\n"),
        properties: {},
        folders: dirs.map((name, i) => ({
          title: name,
          externalId: `${dirs.slice(0, i + 1).join("/")}/`,
          properties: {},
        })),
      };
    },
    rootIsContainer: () => options.rootIsContainer === true,
    async open(_ctx, _config, run) {
      openedFor.push(run?.id);
      const failure = failures.open.shift();
      if (failure) throw failure;
      return session;
    },
  };
  return { connector, files, publishes, openedFor, proposals, failures, unconfirmed };
}

function setup(options: FakeOptions & { includeSubpages?: boolean; maxAttempts?: number } = {}) {
  let time = Date.parse("2026-11-24T10:00:00.000Z");
  let id = 0;
  const dest = fakeDestination(options);
  const host: MemoryHost = createMemoryHost({
    connectors: [dest.connector],
    clock: { now: () => new Date(time) },
    ids: { uuid: () => `id-${String(++id).padStart(4, "0")}` },
    random: () => 0,
    policy: { retryBaseMs: 1_000, maxAttempts: options.maxAttempts ?? 3 },
  });
  const { state } = host;
  const at = () => new Date(time).toISOString();
  state.users.set("u1", { id: "u1", name: "Maya", email: "maya@example.com" });
  state.connections.set("c1", {
    id: "c1",
    workspaceId: "w1",
    connector: "fake",
    name: "Fake",
    authMethod: "token",
    settings: {},
    status: "active",
    lastError: null,
    credentials: { token: "secret" },
  });
  let sort = 0;
  const doc = (
    docId: string,
    title: string,
    markdown: string,
    parentId: string | null = "root",
  ) => {
    state.documents.set(docId, {
      id: docId,
      workspaceId: "w1",
      parentId,
      title,
      properties: {},
      markdown,
      sortKey: String(++sort).padStart(4, "0"),
      createdAt: at(),
      updatedAt: at(),
      updatedBy: "u1",
      deletedAt: null,
    });
  };
  const edit = (docId: string, markdown: string) => {
    const current = state.documents.get(docId)!;
    state.documents.set(docId, { ...current, markdown });
  };
  doc("root", "Home", "Welcome.", null);
  const publication: Publication = {
    id: "p1",
    workspaceId: "w1",
    connectionId: "c1",
    documentId: "root",
    includeSubpages: options.includeSubpages ?? true,
    filter: null,
    config: {},
    autoPublish: false,
    lastRunAt: null,
    createdBy: "u1",
  };
  state.publications.set("p1", publication);
  let runs = 0;
  const queue = (action: RunAction, runOptions: Record<string, unknown>, trigger: RunTrigger) => {
    const runId = `run-${++runs}`;
    state.runs.set(runId, {
      id: runId,
      publicationId: "p1",
      workspaceId: "w1",
      action,
      trigger,
      options: runOptions,
      status: "queued",
      attempt: 0,
      runAt: at(),
      steps: [],
      summary: null,
      error: null,
      requestedBy: "u1",
      createdAt: at(),
      startedAt: null,
      finishedAt: null,
    });
    return runId;
  };
  const execute = async (runId: string) => {
    const outcome = await runPublication(host, runId);
    return { outcome, run: state.runs.get(runId)! };
  };
  const run = (
    action: RunAction = "publish",
    runOptions: Record<string, unknown> = {},
    trigger: RunTrigger = "manual",
  ) => execute(queue(action, runOptions, trigger));
  const resolve = (documentId: string, resolution: string) =>
    run("resolve", { documentId, resolution });
  const item = (documentId: string): PublicationItem =>
    [...state.items.values()].find((i) => i.documentId === documentId)!;
  return {
    host,
    state,
    dest,
    doc,
    edit,
    run,
    queue,
    execute,
    resolve,
    item,
    advance: (ms: number) => (time += ms),
  };
}

const names = (run: Run) => run.steps.map((s) => s.step);
const stepsOf = (run: Run, name: string) => run.steps.filter((s) => s.step === name);

describe("publishing", () => {
  test("publishes once, and a second run with nothing changed writes nothing", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi there.");

    const first = await t.run();
    expect(first.outcome).toEqual({ status: "succeeded" });
    expect(names(first.run)).toEqual(["attempt", "open", "published", "published"]);
    expect(first.run.summary).toMatchObject({ ok: 2, published: 2, failed: 0 });
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nHi there.");
    expect(t.item("a")).toMatchObject({
      state: "published",
      externalId: "hello.md",
      externalUrl: "https://dest.test/hello.md",
      lastRemoteHash: "h:# Hello\n\nHi there.",
      lastPublishedContent: "# Hello\n\nHi there.",
      pendingSince: null,
      pendingHash: null,
    });
    expect(t.state.publications.get("p1")!.lastRunAt).not.toBeNull();

    const second = await t.run();
    expect(second.outcome).toEqual({ status: "succeeded" });
    expect(names(second.run)).toEqual(["attempt", "open", "unchanged", "unchanged"]);
    expect(second.run.summary).toMatchObject({ ok: 2, published: 0, unchanged: 2 });
    expect(t.dest.publishes).toHaveLength(1);
    expect(t.state.finished.map((f) => f.status)).toEqual(["succeeded", "succeeded"]);
  });

  test("an edited document is written again over the same file", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi there.");
    await t.run();
    t.edit("a", "Hi again.");

    const { run } = await t.run();
    expect(stepsOf(run, "published").map((s) => s.documentId)).toEqual(["a"]);
    expect(t.dest.publishes[1]).toEqual(["hello.md"]);
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nHi again.");
  });

  test.each([
    ["can", true],
    ["cannot", false],
  ])(
    "a delayed automatic run writes only the page that changed (%s read the destination)",
    async (_, remoteState) => {
      const t = setup({ capabilities: { remoteState } });
      t.doc("a", "Hello", "Hi there.");
      t.doc("b", "Other", "Untouched.");
      await t.run();
      t.doc("c", "New", "Never published.");
      await t.host.items.ensure(t.state.publications.get("p1")!, "c");
      t.edit("a", "Hi again.");
      // What a host does when it queues a run for later (auto-publish delay, scheduledAt).
      for (const item of t.state.items.values()) {
        if (item.state === "draft") t.state.items.set(item.id, { ...item, state: "scheduled" });
      }

      const { run } = await t.run("publish", {}, "auto");
      expect(run.summary).toMatchObject({ published: 2, unchanged: 2 });
      expect([...(t.dest.publishes[1] ?? [])].sort()).toEqual(["hello.md", "new.md"]);
      expect([..."abc", "root"].map((id) => t.item(id).state)).toEqual([
        "published",
        "published",
        "published",
        "published",
      ]);
    },
  );

  test("a create that crashed after the remote write is adopted, not made twice", async () => {
    const t = setup({ includeSubpages: false });
    const update = t.host.items.update.bind(t.host.items);
    let crashed = false;
    t.host.items.update = async (id, patch) => {
      if (!crashed && patch.state === "published") {
        crashed = true;
        throw new Error("The database went away");
      }
      return update(id, patch);
    };

    const first = await t.run();
    expect(first.outcome.status).toBe("retry");
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    expect(t.item("root")).toMatchObject({
      state: "publishing",
      externalId: null,
      pendingSince: "2026-11-24T10:00:00.000Z",
    });
    expect(t.item("root").pendingHash).not.toBeNull();
    expect(first.run.status).toBe("queued");

    t.advance(1_000);
    const second = await t.execute(first.run.id);
    expect(second.outcome).toEqual({ status: "succeeded" });
    expect(names(second.run).slice(-3)).toEqual(["open", "adopt", "in_sync"]);
    expect(t.dest.publishes).toHaveLength(1);
    expect(t.item("root")).toMatchObject({
      state: "published",
      externalId: "home.md",
      pendingSince: null,
      pendingHash: null,
    });
  });

  test("a pending create is adopted even when the document changed since", async () => {
    const t = setup({ includeSubpages: false });
    const update = t.host.items.update.bind(t.host.items);
    let crashed = false;
    t.host.items.update = async (id, patch) => {
      if (!crashed && patch.state === "published") {
        crashed = true;
        throw new Error("The database went away");
      }
      return update(id, patch);
    };
    const first = await t.run();
    t.edit("root", "Welcome back.");

    t.advance(1_000);
    await t.execute(first.run.id);
    expect(t.dest.publishes).toEqual([["home.md"], ["home.md"]]);
    expect([...t.dest.files.keys()]).toEqual(["home.md"]);
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome back.");
    expect(t.item("root")).toMatchObject({ state: "published", externalId: "home.md" });
  });
});

describe("divergence", () => {
  test("both changed: nothing is overwritten, and a pull request is proposed", async () => {
    const t = setup({ capabilities: { conflicts: "pullRequest" } });
    t.doc("a", "Hello", "One.\n\nTwo.");
    await t.run();
    t.dest.files.set("hello.md", "# Hello\n\nOne, there.\n\nTwo.");
    t.edit("a", "One.\n\nTwo, here.");

    const { run } = await t.run();
    expect(run.summary).toMatchObject({ diverged: 1, published: 0 });
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nOne, there.\n\nTwo.");
    expect(t.dest.proposals.map((p) => p.externalId)).toEqual(["hello.md"]);
    expect(t.item("a").state).toBe("diverged");
    expect(t.item("a").divergence).toMatchObject({
      reason: "both_changed",
      base: "# Hello\n\nOne.\n\nTwo.",
      ours: "# Hello\n\nOne.\n\nTwo, here.",
      theirs: "# Hello\n\nOne, there.\n\nTwo.",
      clean: true,
      pullRequest: "https://dest.test/pull/1",
      branch: "lydie",
    });
    expect(stepsOf(run, "diverged")[0]!.detail).toEqual({
      reason: "both_changed",
      pullRequest: "https://dest.test/pull/1",
    });
  });

  test("a file already at the destination that is not ours", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.files.set("home.md", "# Home\n\nSomeone else's.");

    const { run } = await t.run();
    expect(t.dest.publishes).toHaveLength(0);
    expect(t.item("root").divergence).toMatchObject({
      reason: "exists",
      base: null,
      theirs: "# Home\n\nSomeone else's.",
    });
    expect(run.summary).toMatchObject({ diverged: 1 });

    await t.resolve("root", "overwrite");
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    expect(t.item("root").state).toBe("published");
  });

  test("an identical file already there is adopted", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.files.set("home.md", "# Home\n\nWelcome.");

    const { run } = await t.run();
    expect(names(run)).toEqual(["attempt", "open", "adopt", "in_sync"]);
    expect(t.dest.publishes).toHaveLength(0);
    expect(t.item("root")).toMatchObject({ state: "published", externalId: "home.md" });
  });

  test("deleted there: no proposal; keep remote lets the deletion stand until a manual run", async () => {
    const t = setup({ includeSubpages: false, capabilities: { conflicts: "pullRequest" } });
    await t.run();
    t.dest.files.delete("home.md");

    const auto = await t.run("publish", {}, "auto");
    expect(t.item("root").state).toBe("diverged");
    expect(t.item("root").divergence).toMatchObject({ reason: "remote_deleted", theirs: null });
    expect(t.item("root").divergence!.pullRequest).toBeUndefined();
    expect(t.dest.proposals).toHaveLength(0);
    expect(auto.run.summary).toMatchObject({ diverged: 1 });
    const detectedAt = t.item("root").divergence!.detectedAt;

    t.advance(60_000);
    const kept = await t.resolve("root", "keepRemote");
    expect(stepsOf(kept.run, "keep_remote")[0]!.detail).toEqual({ deleted: true });
    expect(kept.run.summary).toMatchObject({ unpublished: 1 });
    expect(t.dest.files.has("home.md")).toBe(false);
    expect(t.item("root")).toMatchObject({
      state: "unpublished",
      externalId: null,
      externalUrl: null,
      lastRemoteHash: null,
      lastPublishedHash: null,
      divergence: {
        reason: "remote_deleted",
        detectedAt,
        keptAt: "2026-11-24T10:01:00.000Z",
      },
    });
    expect(t.state.documents.has("root")).toBe(true);

    for (const trigger of ["auto", "poll"] as const) {
      const skipped = await t.run("publish", {}, trigger);
      expect(names(skipped.run)).toEqual(["attempt", "open", "deleted_there"]);
      expect(t.dest.files.has("home.md")).toBe(false);
    }

    const manual = await t.run();
    expect(stepsOf(manual.run, "published")).toHaveLength(1);
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    expect(t.item("root")).toMatchObject({ state: "published", divergence: null });
  });
});

describe("pulling remote edits", () => {
  test("an edit there with the document unchanged is pulled into the body", async () => {
    const t = setup({ includeSubpages: false });
    await t.run();
    t.dest.files.set("home.md", "# Home\n\nWelcome, from there.");

    const { run } = await t.run();
    expect(stepsOf(run, "pulled")[0]!.detail).toEqual({ status: "applied", merged: false });
    expect(t.state.documents.get("root")!.markdown).toBe("Welcome, from there.");
    expect(t.state.documents.get("root")!.updatedBy).toBe("system:publication.p1");
    expect(t.dest.publishes).toHaveLength(1);
    expect(t.item("root")).toMatchObject({
      state: "published",
      lastRemoteHash: "h:# Home\n\nWelcome, from there.",
    });
  });

  test("resolve with pull merges both sides and publishes the merge", async () => {
    const t = setup({ includeSubpages: false });
    t.edit("root", "One.\n\nTwo.\n\nThree.");
    await t.run();
    t.dest.files.set("home.md", "# Home\n\nOne, there.\n\nTwo.\n\nThree.");
    t.edit("root", "One.\n\nTwo.\n\nThree, here.");
    await t.run();
    expect(t.item("root").divergence).toMatchObject({ reason: "both_changed" });

    const { run } = await t.resolve("root", "pull");
    expect(stepsOf(run, "pulled")[0]!.detail).toEqual({ status: "applied", merged: true });
    expect(t.state.documents.get("root")!.markdown).toBe("One, there.\n\nTwo.\n\nThree, here.");
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nOne, there.\n\nTwo.\n\nThree, here.");
    expect(t.item("root")).toMatchObject({ state: "published", divergence: null });
  });

  test("a pull whose edits overlap stays diverged", async () => {
    const t = setup({ includeSubpages: false });
    await t.run();
    t.dest.files.set("home.md", "# Home\n\nWelcome from there.");
    t.edit("root", "Welcome from here.");
    await t.run();

    const { run } = await t.resolve("root", "pull");
    expect(stepsOf(run, "pulled")).toHaveLength(0);
    expect(t.item("root").divergence).toMatchObject({ reason: "pull_conflict", clean: false });
    expect(t.state.documents.get("root")!.markdown).toBe("Welcome from here.");
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome from there.");
  });

  test("keep remote on an edit there accepts it as published", async () => {
    const t = setup({ includeSubpages: false });
    await t.run();
    t.dest.files.set("home.md", "# Home\n\nTheirs.");
    t.edit("root", "Ours.");
    await t.run();

    const { run } = await t.resolve("root", "keepRemote");
    expect(names(run)).toContain("keep_remote");
    expect(t.item("root")).toMatchObject({
      state: "published",
      lastRemoteHash: "h:# Home\n\nTheirs.",
      divergence: null,
    });
    expect(t.state.documents.get("root")!.markdown).toBe("Ours.");
  });
});

describe("import", () => {
  test("makes documents and folders for what the destination has, once", async () => {
    const t = setup({ rootIsContainer: true });
    t.doc("existing", "Existing", "Ours.");
    t.dest.files.set("notes/hello.md", "# Hello\n\nHi.");
    t.dest.files.set("notes/bye.md", "# Bye\n\nBye.");
    t.dest.files.set("existing.md", "# Existing\n\nTheirs.");

    const { run } = await t.run("publish", { import: true });
    expect(run.summary).toMatchObject({ imported: 2, diverged: 1 });
    expect(stepsOf(run, "import")[0]!.detail).toEqual({
      reason: "A document with this title is already in the folder",
      externalId: "existing.md",
    });
    const docs = [...t.state.documents.values()];
    const folder = docs.find((d) => d.title === "notes")!;
    expect(folder.parentId).toBe("root");
    expect(
      docs
        .filter((d) => d.parentId === folder.id)
        .map((d) => [d.title, d.markdown])
        .sort(([a = ""], [b = ""]) => a.localeCompare(b)),
    ).toEqual([
      ["Bye", "Bye."],
      ["Hello", "Hi."],
    ]);
    expect(t.item(folder.id)).toMatchObject({ state: "published", externalId: "notes/" });
    const hello = docs.find((d) => d.title === "Hello")!;
    expect(t.item(hello.id)).toMatchObject({
      state: "published",
      externalId: "notes/hello.md",
      lastPublishedContent: "# Hello\n\nHi.",
    });
    expect(t.item(hello.id).lastPublishedHash).not.toBeNull();
    // The root stands for the folder and is not published; the file already there diverges.
    expect(t.item("root")).toBeUndefined();
    expect(t.item("existing").divergence).toMatchObject({ reason: "exists" });
    expect(t.dest.publishes).toHaveLength(0);

    const again = await t.run("publish", { import: true });
    expect(again.run.summary).toMatchObject({ imported: 0, unchanged: 2 });
    expect([...t.state.documents.values()]).toHaveLength(docs.length);
    expect(t.dest.publishes).toHaveLength(0);
  });

  test("is skipped when the requester is gone", async () => {
    const t = setup({ rootIsContainer: true });
    t.dest.files.set("hello.md", "# Hello\n\nHi.");
    t.state.users.delete("u1");

    const { run } = await t.run("publish", { import: true });
    expect(stepsOf(run, "import")[0]!.detail).toEqual({
      reason: "Whoever asked for the run is gone",
    });
    expect(t.state.documents.size).toBe(1);
  });
});

describe("failures", () => {
  test("a retryable error retries with backoff, then fails the run and its open items", async () => {
    const t = setup({ includeSubpages: false, maxAttempts: 3 });
    t.dest.failures.open.push(
      new ConnectorError("rate_limited", "Slow down", { retryAfterMs: 30_000 }),
      new ConnectorError("network", "Unreachable"),
      new ConnectorError("network", "Unreachable"),
    );

    const first = await t.run();
    expect(first.outcome).toEqual({
      status: "retry",
      retryAt: new Date("2026-11-24T10:00:30.000Z"),
    });
    expect(first.run).toMatchObject({
      status: "queued",
      attempt: 1,
      runAt: "2026-11-24T10:00:30.000Z",
      error: { kind: "rate_limited", message: "Slow down", retryAt: "2026-11-24T10:00:30.000Z" },
    });
    expect(t.state.queue).toEqual([{ runId: first.run.id, runAt: "2026-11-24T10:00:30.000Z" }]);

    t.advance(30_000);
    const second = await t.execute(first.run.id);
    expect(second.outcome.retryAt).toEqual(new Date("2026-11-24T10:00:32.000Z"));
    expect(second.run.attempt).toBe(2);
    t.advance(2_000);

    t.state.items.set("i1", {
      ...(await t.host.items.ensure(t.state.publications.get("p1")!, "root")),
      id: "i1",
    });
    const third = await t.execute(first.run.id);
    expect(third.outcome).toEqual({ status: "failed" });
    expect(third.run).toMatchObject({
      status: "failed",
      error: { kind: "network", message: "Unreachable", attempts: 3 },
    });
    expect(names(third.run)).toEqual(["attempt", "error", "attempt", "error", "attempt", "error"]);
    expect(t.dest.openedFor).toEqual([first.run.id, first.run.id, first.run.id]);
    expect(t.state.items.get("i1")).toMatchObject({
      state: "failed",
      lastError: { kind: "network", message: "Unreachable" },
    });
    expect(t.state.finished).toHaveLength(1);
  });

  test("an auth error fails at once and marks the connection; success clears it", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.failures.open.push(new ConnectorError("auth", "Bad token"));

    const failed = await t.run();
    expect(failed.outcome).toEqual({ status: "failed" });
    expect(failed.run.error).toEqual({ kind: "auth", message: "Bad token", attempts: 1 });
    expect(t.state.connections.get("c1")).toMatchObject({
      status: "error",
      lastError: "Bad token",
    });

    await t.run();
    expect(t.state.connections.get("c1")).toMatchObject({ status: "active", lastError: null });
  });

  test("a fatal error on one item fails that item only", async () => {
    const t = setup({ capabilities: { format: "html" } });
    t.doc("a", "Hello", "Hi.");
    t.dest.failures.publish.push(new ConnectorError("invalid", "Rejected", { status: 400 }));

    const { outcome, run } = await t.run();
    expect(outcome).toEqual({ status: "partial" });
    expect(t.item("root")).toMatchObject({
      state: "failed",
      lastError: { kind: "invalid", message: "Rejected", status: 400 },
    });
    expect(t.item("a").state).toBe("published");
    expect(names(run)).toEqual(["attempt", "open", "item_failed", "published"]);
  });

  test("a run whose publication is gone is cancelled", async () => {
    const t = setup();
    t.state.publications.delete("p1");
    const { outcome, run } = await t.run();
    expect(outcome).toEqual({ status: "skipped" });
    expect(run.status).toBe("cancelled");
  });

  test("backoff doubles per attempt and honours retry-after", () => {
    expect(backoffMs(1, undefined, 1_000, () => 0)).toBe(1_000);
    expect(backoffMs(3, undefined, 1_000, () => 0)).toBe(4_000);
    expect(backoffMs(3, undefined, 1_000, () => 0.5)).toBe(4_400);
    expect(backoffMs(1, 30_000, 1_000, () => 0)).toBe(30_000);
    expect(backoffMs(30, undefined, 1_000, () => 0)).toBe(3_600_000);
  });
});

describe("unpublishing", () => {
  test("delete: the files go, and the items forget them", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    await t.run();

    const { run } = await t.run("unpublish");
    expect(run.summary).toMatchObject({ unpublished: 2 });
    expect(t.dest.files.size).toBe(0);
    expect(t.item("a")).toMatchObject({
      state: "unpublished",
      externalId: null,
      externalUrl: null,
      lastRemoteHash: null,
      lastPublishedHash: null,
    });
  });

  test("draft: the post stays, and what it is now is recorded", async () => {
    const t = setup({ includeSubpages: false, capabilities: { unpublish: "draft" } });
    await t.run();

    await t.run("unpublish");
    expect(t.dest.files.get("home.md")).toBe("draft\n# Home\n\nWelcome.");
    expect(t.item("root")).toMatchObject({
      state: "unpublished",
      externalId: "home.md",
      lastRemoteHash: "h:draft\n# Home\n\nWelcome.",
      lastPublishedContent: "draft\n# Home\n\nWelcome.",
      lastPublishedHash: null,
    });

    // Published again: our own draft is not taken for an edit made there.
    const again = await t.run();
    expect(stepsOf(again.run, "published")).toHaveLength(1);
    expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
  });

  // What a reader of the destination finds, after each automatic run that could bring a page back.
  const automatic = ["auto", "poll"] as const;

  test("delete: taken down stays down through edits and polls, until someone publishes", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    await t.run();
    await t.run("unpublish");
    expect([...t.dest.files.keys()]).toEqual([]);

    t.edit("a", "Hi, edited.");
    for (const trigger of automatic) {
      const { run } = await t.run("publish", {}, trigger);
      expect(run.status).toBe("succeeded");
      expect([...t.dest.files.keys()]).toEqual([]);
      expect(t.item("a").state).toBe("unpublished");
    }

    await t.run();
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nHi, edited.");
    t.edit("a", "Hi, twice.");
    await t.run("publish", {}, "auto");
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nHi, twice.");
  });

  test("draft: a post back in draft is not made public by an edit or a poll", async () => {
    const t = setup({ includeSubpages: false, capabilities: { unpublish: "draft" } });
    await t.run();
    await t.run("unpublish");
    t.edit("root", "Welcome, edited.");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect(t.dest.files.get("home.md")).toBe("draft\n# Home\n\nWelcome.");
    }
  });

  test("a page added after the publication was taken down waits for someone to publish", async () => {
    const t = setup();
    await t.run();
    await t.run("unpublish");
    t.doc("b", "New", "Later.");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect([...t.dest.files.keys()]).toEqual([]);
    }
    await t.run();
    expect([...t.dest.files.keys()].sort()).toEqual(["home.md", "new.md"]);
  });

  test("taken down before anything was out: nothing goes out by itself", async () => {
    const t = setup();
    await t.run("unpublish");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect([...t.dest.files.keys()]).toEqual([]);
    }
  });

  test("a page the destination refused to take down is not written again by itself", async () => {
    const t = setup({ includeSubpages: false, capabilities: { unpublish: "draft" } });
    await t.run();
    t.dest.failures.unpublish.push(new ConnectorError("invalid", "No", { retryable: false }));
    await t.run("unpublish");
    expect(t.item("root").state).toBe("failed");
    t.edit("root", "Secret now.");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    }
    await t.run("unpublish");
    expect(t.item("root").state).toBe("unpublished");
  });

  test("a create that crashed before the publication was taken down is not adopted by itself", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.unconfirmed.add("root");
    await t.run();
    expect(t.item("root")).toMatchObject({ state: "failed", externalId: null });
    await t.run("unpublish");
    expect(t.item("root").state).toBe("failed");
    t.edit("root", "Secret now.");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect(t.dest.files.get("home.md")).toBe("# Home\n\nWelcome.");
    }

    t.dest.unconfirmed.clear();
    await t.run();
    await t.run("unpublish");
    expect([...t.dest.files.keys()]).toEqual([]);
    expect(t.item("root").state).toBe("unpublished");
  });

  test("out of the trash: down until someone publishes it", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    await t.run();
    const a = t.state.documents.get("a")!;
    t.state.documents.set("a", { ...a, deletedAt: "2026-11-24T11:00:00.000Z" });
    await t.run("publish", {}, "auto");
    expect(t.dest.files.has("hello.md")).toBe(false);

    t.state.documents.set("a", a);
    t.doc("b", "New", "Later.");
    for (const trigger of automatic) {
      await t.run("publish", {}, trigger);
      expect([...t.dest.files.keys()].sort()).toEqual(["home.md", "new.md"]);
    }
    await t.run();
    expect(t.dest.files.has("hello.md")).toBe(true);
  });

  test("the publication's filter still puts a page out and takes it down by itself", async () => {
    const t = setup();
    const only = { property: "status", equals: "published" };
    t.state.publications.set("p1", { ...t.state.publications.get("p1")!, filter: only });
    t.doc("a", "Hello", "Hi.");
    const a = t.state.documents.get("a")!;
    const status = (value: string) =>
      t.state.documents.set("a", { ...a, properties: { status: value } });
    const out = async () => {
      await t.run("publish", {}, "auto");
      return t.dest.files.has("hello.md");
    };
    status("published");
    expect(await out()).toBe(true);
    status("draft");
    expect(await out()).toBe(false);
    status("published");
    expect(await out()).toBe(true);

    // Taken down while the filter had it out already: the filter no longer brings it back.
    status("draft");
    expect(await out()).toBe(false);
    await t.run("unpublish");
    status("published");
    expect(await out()).toBe(false);
  });

  test("a publication whose person lost access pauses, and still takes down what is trashed", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    t.doc("b", "Bye", "Bye.");
    await t.run();
    const readers = (list: string[]) => {
      for (const [id, doc] of t.state.documents)
        t.state.documents.set(id, { ...doc, readers: list });
    };
    readers(["u2"]);
    t.edit("a", "Changed since.");
    for (const trigger of ["auto", "poll", "manual"] as const) {
      const { run } = await t.run("publish", {}, trigger);
      expect(names(run)).toEqual(["attempt", "open", "paused"]);
      expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nHi.");
      expect(t.dest.files.size).toBe(3);
    }

    const b = t.state.documents.get("b")!;
    t.state.documents.set("b", { ...b, deletedAt: "2026-11-24T11:00:00.000Z" });
    await t.run("publish", {}, "auto");
    expect([...t.dest.files.keys()].sort()).toEqual(["hello.md", "home.md"]);

    // Someone who can read it goes on from there.
    readers(["u1", "u2"]);
    await t.run("publish", {}, "auto");
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nChanged since.");

    // The publication's own page in the trash takes everything down, whoever is left.
    readers(["u2"]);
    const root = t.state.documents.get("root")!;
    t.state.documents.set("root", { ...root, deletedAt: "2026-11-24T12:00:00.000Z" });
    await t.run("publish", {}, "auto");
    expect(t.dest.files.size).toBe(0);
  });

  test("a document that left the publication is taken down", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    await t.run();
    const a = t.state.documents.get("a")!;
    t.state.documents.set("a", { ...a, deletedAt: "2026-11-24T11:00:00.000Z" });

    const { run } = await t.run();
    expect(names(run)).toEqual(["attempt", "open", "unchanged", "unpublished"]);
    expect(t.dest.files.has("hello.md")).toBe(false);
    expect(t.item("a").state).toBe("unpublished");
  });
});

describe("assets", () => {
  test("two pages that each have their own image.png each show their own", async () => {
    const t = setup();
    t.doc("a", "Trip", "![[image.png]]");
    t.doc("b", "Recipe", "![[image.png]]");
    for (const [attachmentId, documentId, sha256] of [
      ["att-a", "a", "a".repeat(64)],
      ["att-b", "b", "b".repeat(64)],
    ] as const) {
      t.state.attachments.set(attachmentId, {
        attachmentId,
        workspaceId: "w1",
        documentId,
        filename: "image.png",
        contentType: "image/png",
        sha256,
        size: 1,
      });
      t.state.uploads.set(`c1:${sha256}`, { id: null, url: `https://cdn.test/${attachmentId}` });
    }
    const render = t.dest.connector.render;
    t.dest.connector.render = (doc, config, helpers) => ({
      ...render(doc, config, helpers),
      content: `# ${doc.title}\n\n${helpers.assetUrl("image.png")}`,
    });

    await t.run();
    expect(t.dest.files.get("trip.md")).toBe("# Trip\n\nhttps://cdn.test/att-a");
    expect(t.dest.files.get("recipe.md")).toBe("# Recipe\n\nhttps://cdn.test/att-b");
  });

  test.each(["att-1", "att-2"])(
    "a page without the file shows the newest one of that name (%s listed first)",
    async (first) => {
      const listed = [first, first === "att-1" ? "att-2" : "att-1"];
      const t = setup();
      t.doc("a", "Trip", "![[image.png]]");
      t.doc("b", "Recipe", "");
      t.doc("c", "Diary", "");
      for (const attachmentId of listed) {
        const sha256 = attachmentId.at(-1)!.repeat(64);
        t.state.attachments.set(attachmentId, {
          attachmentId,
          workspaceId: "w1",
          documentId: attachmentId === "att-1" ? "b" : "c",
          filename: "image.png",
          contentType: "image/png",
          sha256,
          size: 1,
        });
        t.state.uploads.set(`c1:${sha256}`, { id: null, url: `https://cdn.test/${attachmentId}` });
      }
      const render = t.dest.connector.render;
      t.dest.connector.render = (doc, config, helpers) => ({
        ...render(doc, config, helpers),
        content: String(helpers.assetUrl("image.png")),
      });
      await t.run();
      expect(t.dest.files.get("trip.md")).toBe("https://cdn.test/att-2");
    },
  );
});

// A promise the test settles.
function gate<T = void>() {
  let open!: (value: T) => void;
  const opened = new Promise<T>((resolve) => (open = resolve));
  return { opened, open };
}

describe("run lifecycle", () => {
  test("a run claimed again ends once: the earlier claim's end is ignored", async () => {
    const t = setup({ includeSubpages: false });
    const credentials = t.host.connections.credentials.bind(t.host.connections);
    const held = gate();
    let calls = 0;
    t.host.connections.credentials = async (connection, connector): Promise<Credentials> => {
      if (++calls === 1) await held.opened;
      return credentials(connection, connector);
    };
    const runId = t.queue("publish", {}, "manual");

    const stale = runPublication(t.host, runId);
    await Bun.sleep(0);
    const current = await t.execute(runId);
    expect(current.outcome).toEqual({ status: "succeeded" });
    expect(current.run.attempt).toBe(2);
    held.open();

    expect(await stale).toEqual({ status: "skipped" });
    expect(t.state.runs.get(runId)).toMatchObject({ status: "succeeded", attempt: 2 });
    expect(t.state.finished).toHaveLength(1);
  });

  test("a run that fails for good after it was claimed again leaves the items alone", async () => {
    const t = setup({ includeSubpages: false, maxAttempts: 1 });
    const credentials = t.host.connections.credentials.bind(t.host.connections);
    const held = gate();
    let calls = 0;
    t.host.connections.credentials = async (connection, connector): Promise<Credentials> => {
      if (++calls === 1) {
        await held.opened;
        throw new ConnectorError("network", "Unreachable");
      }
      return credentials(connection, connector);
    };
    const runId = t.queue("publish", {}, "manual");
    const stale = runPublication(t.host, runId);
    await Bun.sleep(0);
    await t.execute(runId);
    held.open();

    expect(await stale).toEqual({ status: "skipped" });
    expect(t.item("root").state).toBe("published");
    expect(t.state.runs.get(runId)!.status).toBe("succeeded");
  });

  test("a retried run is not claimed before its time", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.failures.open.push(new ConnectorError("network", "Unreachable"));
    const first = await t.run();
    expect(first.outcome.status).toBe("retry");

    const early = await t.execute(first.run.id);
    expect(early.outcome).toEqual({ status: "skipped" });
    expect(early.run).toMatchObject({ status: "queued", attempt: 1 });

    t.advance(1_000);
    expect((await t.execute(first.run.id)).outcome).toEqual({ status: "succeeded" });
  });

  test("a run cancelled while it runs is not queued again", async () => {
    const t = setup({ includeSubpages: false });
    const credentials = t.host.connections.credentials.bind(t.host.connections);
    const held = gate();
    t.host.connections.credentials = async (connection, connector) => {
      await held.opened;
      return credentials(connection, connector);
    };
    t.dest.failures.open.push(new ConnectorError("network", "Unreachable"));
    const runId = t.queue("publish", {}, "manual");
    const running = runPublication(t.host, runId);
    await Bun.sleep(0);
    const run = t.state.runs.get(runId)!;
    t.state.runs.set(runId, { ...run, status: "cancelled" });
    held.open();

    expect(await running).toEqual({ status: "skipped" });
    expect(t.state.runs.get(runId)!.status).toBe("cancelled");
    expect(t.state.queue).toEqual([]);
  });

  test("a status found with credentials replaced since is not recorded", async () => {
    const t = setup({ includeSubpages: false });
    const connection = t.state.connections.get("c1")!;
    t.state.connections.set("c1", { ...connection, status: "error", lastError: "Bad token" });
    const credentials = t.host.connections.credentials.bind(t.host.connections);
    t.host.connections.credentials = async (c, connector) => {
      const used = await credentials(c, connector);
      const row = t.state.connections.get("c1")!;
      t.state.connections.set("c1", { ...row, credentials: { token: "newer" } });
      return used;
    };

    expect((await t.run()).outcome).toEqual({ status: "succeeded" });
    expect(t.state.connections.get("c1")).toMatchObject({
      status: "error",
      lastError: "Bad token",
    });
  });
});

describe("item lifecycle", () => {
  test("published as of the read: an edit made during the run is newer", async () => {
    const t = setup({ includeSubpages: false });
    const bodies = t.host.documents.bodies.bind(t.host.documents);
    t.host.documents.bodies = async (ids) => {
      const read = await bodies(ids);
      t.advance(5_000);
      return read;
    };

    await t.run();
    expect(t.item("root").lastPublishedAt).toBe("2026-11-24T10:00:00.000Z");
    expect(t.state.publications.get("p1")!.lastRunAt).toBe("2026-11-24T10:00:00.000Z");
  });

  test("an item someone else moved since the run read it is left to them", async () => {
    const t = setup({ includeSubpages: false, capabilities: { remoteState: false } });
    await t.run();
    t.edit("root", "Changed.");
    const list = t.host.items.list.bind(t.host.items);
    t.host.items.list = async (publicationId) => {
      const items = await list(publicationId);
      const root = t.item("root");
      t.state.items.set(root.id, { ...root, state: "unpublished" });
      return items;
    };

    const { run } = await t.run();
    expect(names(run)).toEqual(["attempt", "open", "item_changed"]);
    expect(t.dest.publishes).toHaveLength(1);
    expect(t.item("root").state).toBe("unpublished");
  });

  test("a write the destination did not confirm fails its item and keeps the marker", async () => {
    const t = setup({ includeSubpages: false });
    t.dest.unconfirmed.add("root");

    const { outcome } = await t.run();
    expect(outcome).toEqual({ status: "failed" });
    expect(t.item("root")).toMatchObject({ state: "failed", externalId: null });
    expect(t.item("root").pendingSince).not.toBeNull();

    t.dest.unconfirmed.clear();
    const again = await t.run();
    expect(names(again.run).slice(-2)).toEqual(["adopt", "in_sync"]);
    expect(t.dest.publishes).toHaveLength(1);
    expect(t.item("root")).toMatchObject({ state: "published", lastError: null });
  });

  test("a run that fails for good fails what was not out yet, not what is published", async () => {
    const t = setup();
    await t.run();
    t.doc("a", "Hello", "Hi.");
    await t.host.items.ensure(t.state.publications.get("p1")!, "a");
    t.dest.failures.open.push(new ConnectorError("invalid", "Rejected"));

    expect((await t.run()).outcome).toEqual({ status: "failed" });
    expect(t.item("root").state).toBe("published");
    expect(t.item("a")).toMatchObject({ state: "failed", lastError: { kind: "invalid" } });
  });

  test("a divergence found again as it was is not proposed again", async () => {
    const t = setup({ includeSubpages: false, capabilities: { conflicts: "pullRequest" } });
    await t.run();
    t.dest.files.set("home.md", "# Home\n\nTheirs.");
    t.edit("root", "Ours.");
    await t.run();
    const divergence = t.item("root").divergence;
    expect(t.dest.proposals).toHaveLength(1);

    t.advance(60_000);
    const { run } = await t.run("publish", {}, "poll");
    expect(stepsOf(run, "diverged")[0]!.status).toBe("skipped");
    expect(run.summary).toMatchObject({ diverged: 1 });
    expect(t.dest.proposals).toHaveLength(1);
    expect(t.item("root").divergence).toEqual(divergence);
  });

  test("one resolve run settles each document as chosen", async () => {
    const t = setup();
    t.doc("a", "Hello", "Hi.");
    t.doc("b", "Bye", "Bye.");
    await t.run();
    t.dest.files.set("hello.md", "# Hello\n\nTheirs.");
    t.dest.files.set("bye.md", "# Bye\n\nTheirs.");
    t.edit("a", "Ours.");
    t.edit("b", "Ours.");
    await t.run();
    expect([t.item("a").state, t.item("b").state]).toEqual(["diverged", "diverged"]);

    const { run } = await t.run("resolve", { resolutions: { a: "overwrite", b: "keepRemote" } });
    expect(run.status).toBe("succeeded");
    expect(t.dest.files.get("hello.md")).toBe("# Hello\n\nOurs.");
    expect(t.dest.files.get("bye.md")).toBe("# Bye\n\nTheirs.");
    expect([t.item("a").state, t.item("b").state]).toEqual(["published", "published"]);
    expect(t.item("root").state).toBe("published");
  });
});

describe("what a page names by id", () => {
  const FILMS = "01973200-0000-7000-8000-00000000000a";
  const DIARY = "01973200-0000-7000-8000-00000000000b";
  const ELSEWHERE = "01973200-0000-7000-8000-00000000000c";

  test("has its title, unless it is in another workspace or whoever publishes may not read it", async () => {
    const t = setup();
    t.doc(FILMS, "Films", "", null);
    t.doc(DIARY, "Diary", "", null);
    // The same person's, in another workspace of theirs.
    t.doc(ELSEWHERE, "Clients", "", null);
    t.state.documents.set(ELSEWHERE, {
      ...t.state.documents.get(ELSEWHERE)!,
      workspaceId: "w2",
    });
    t.doc("a", "Trip", `![[${FILMS}.base]] ![[${DIARY}.base]] ![[${ELSEWHERE}.base]]`);
    t.state.documents.set(DIARY, { ...t.state.documents.get(DIARY)!, readers: ["u2"] });
    const render = t.dest.connector.render;
    t.dest.connector.render = (doc, config, helpers) => ({
      ...render(doc, config, helpers),
      content: [FILMS, DIARY, ELSEWHERE].map((id) => String(helpers.titleOf?.(id))).join(),
    });
    await t.run();
    expect(t.dest.files.get("trip.md")).toBe("Films,null,null");
  });
});
