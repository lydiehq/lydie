import {
  type AnyConnector,
  type AssetRef,
  assetRefs,
  attachmentIdIn,
  ConnectorError,
  looksLikeFile,
  type PublishItem,
  type RemoteState,
  type Rendered,
  type Session,
  slugify,
  type SourceDocument,
} from "@lydie/connectors-sdk";
import { attachmentForPage, isUuid } from "@lydie/contract";
import { extract, merge3 } from "@lydie/markdown";
import { type Clock, type Ids, linkKey, sha256, uuid } from "@lydie/runtime";

import type { PublishingHost, RunActor } from "./host";
import type {
  Connection,
  ItemPatch,
  ItemState,
  Publication,
  PublicationItem,
  Run,
  RunStatus,
  RunStep,
  ScopeDoc,
} from "./rows";

// Executes one publication run. Safe to call again for the same run at any point (a worker that
// died mid-run, a retried job): every remote write is decided by comparing the destination's
// current state with what we would write, so a write that already happened is recognised instead
// of repeated, and creates leave a marker that makes a retry look for what they made.

export type RunOutcome = { status: RunStatus | "retry" | "skipped"; retryAt?: Date };

// A collection is linked to as the file it is in a folder: `Books.base`.
const COLLECTION = /\.base$/i;

const systemClock: Clock = { now: () => new Date() };
const randomIds: Ids = { uuid };

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

class RunAbort extends Error {
  constructor(
    readonly error: ConnectorError,
    readonly fatal: boolean,
  ) {
    super(error.message);
  }
}

function asConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  return new ConnectorError("remote", (error as Error)?.message ?? String(error), {
    retryable: true,
    cause: error,
  });
}

export function backoffMs(
  attempt: number,
  retryAfterMs: number | undefined,
  baseMs: number,
  random: () => number = Math.random,
): number {
  const exponential = baseMs * 2 ** Math.max(0, attempt - 1);
  const jitter = exponential * 0.2 * random();
  return Math.max(retryAfterMs ?? 0, Math.min(exponential + jitter, 3_600_000));
}

// The publication's property filter: a document is in when its property equals the value, or
// (a list) contains it, ignoring case.
function inFilter(filter: Publication["filter"], doc: ScopeDoc): boolean {
  if (!filter) return true;
  const value = doc.properties[filter.property];
  const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);
  if (Array.isArray(value)) return value.some((v) => norm(v) === norm(filter.equals));
  return norm(value) === norm(filter.equals);
}

export async function runPublication(
  host: PublishingHost,
  runId: string,
  options: { signal?: AbortSignal } = {},
): Promise<RunOutcome> {
  const claimed = await host.runs.claim(runId);
  if (!claimed) return { status: "skipped" };
  const { run, publication } = claimed;
  const clock = host.clock ?? systemClock;
  const steps: RunStep[] = [...run.steps];
  const step = (
    name: string,
    status: RunStep["status"],
    extra: Omit<RunStep, "at" | "step" | "status"> = {},
  ) => steps.push({ at: clock.now().toISOString(), step: name, status, ...extra });
  step("attempt", "info", { detail: { attempt: run.attempt } });

  let session: Session | null = null;
  let connection: Connection | null = null;
  let runner: Runner | null = null;
  try {
    connection = await host.connections.get(publication.connectionId);
    if (!connection) {
      throw new RunAbort(new ConnectorError("invalid", "The connection was deleted"), true);
    }
    const connector = host.connector(connection.connector);
    if (!connector) {
      throw new RunAbort(
        new ConnectorError("invalid", `Connector ${connection.connector} is not available`),
        true,
      );
    }
    const parsedConfig = connector.configSchema.safeParse(publication.config);
    if (!parsedConfig.success) {
      throw new RunAbort(
        new ConnectorError("invalid", "The publication's config is invalid"),
        true,
      );
    }
    const config = parsedConfig.data;
    const credentials = await host.connections.credentials(connection, connector);
    const requester = await host.actor(run, publication);
    const ctx = host.connections.context({
      connector,
      connection,
      credentials,
      author: requester
        ? { name: requester.name || requester.email, email: requester.email }
        : { name: "Lydie", email: "publish@lydie.co" },
      ...(options.signal ? { signal: options.signal } : {}),
      log: (name, detail) => step(name, "info", detail ? { detail } : {}),
      onRequest: (entry) => step("http", entry.status < 400 ? "ok" : "error", { detail: entry }),
    });
    try {
      session = await connector.open(ctx, config, { id: run.id });
    } catch (error) {
      const e = asConnectorError(error);
      throw new RunAbort(e, !e.retryable);
    }
    step("open", "ok", { detail: { connector: connector.id } });

    runner = new Runner(host, clock, run, publication, connector, config, session, step);
    const summary = await runner.execute();
    if (!(await host.runs.saveSteps(run, steps))) return { status: "skipped" };
    const status: RunStatus =
      summary.failed === 0 ? "succeeded" : summary.ok > 0 ? "partial" : "failed";
    const finished = await host.runs.finish({
      run,
      publication,
      status,
      summary,
      error: null,
      steps,
      at: clock.now().toISOString(),
      readAt: runner.readAt,
    });
    if (!finished) return { status: "skipped" };
    if (connection.status !== "active") {
      await host.connections.setStatus(connection, { status: "active" });
    }
    return { status };
  } catch (error) {
    const abort = error instanceof RunAbort ? error : new RunAbort(asConnectorError(error), false);
    const e = abort.error;
    step("error", "error", {
      detail: { kind: e.kind, message: e.message, retryable: e.retryable && !abort.fatal },
    });
    host.log?.warn("publication run failed", {
      runId,
      attempt: run.attempt,
      error: e.message,
      stack: e.stack,
    });
    if (e.kind === "auth" && connection) {
      await host.connections.setStatus(connection, { status: "error", lastError: e.message });
    }
    if (!abort.fatal && e.retryable && run.attempt < host.policy.maxAttempts) {
      const delay = backoffMs(run.attempt, e.retryAfterMs, host.policy.retryBaseMs, host.random);
      const retryAt = new Date(clock.now().getTime() + delay);
      const retried = await host.runs.retry({
        run,
        publication,
        retryAt: retryAt.toISOString(),
        steps,
        error: { kind: e.kind, message: e.message, retryAt: retryAt.toISOString() },
      });
      return retried ? { status: "retry", retryAt } : { status: "skipped" };
    }
    const finished = await host.runs.finish({
      run,
      publication,
      status: "failed",
      summary: null,
      error: { kind: e.kind, message: e.message, attempts: run.attempt },
      steps,
      at: clock.now().toISOString(),
      readAt: runner?.readAt ?? null,
    });
    if (!finished) return { status: "skipped" };
    await host.items.failOpen(publication.id, { kind: e.kind, message: e.message });
    return { status: "failed" };
  } finally {
    await session?.close().catch(() => {});
  }
}

// An item for a container at the destination (a directory): its document is a folder, never
// rendered, published or unpublished.
const isContainer = (externalId: string | null) => externalId?.endsWith("/") === true;

type AssetPlacement = { url: string; id: string | null; path?: string; ref: AssetRef };

const assetKey = (documentId: string, ref: string) => `${documentId}\u0000${ref}`;

// What a run that publishes from what it read may still write over: the host marks a published
// item updated_pending when its document changes, and the run's `readAt` has it marked again if
// the change came after the read.
function expectedStates(item: PublicationItem): ItemState[] {
  return item.state === "published" || item.state === "updated_pending"
    ? ["published", "updated_pending"]
    : [item.state];
}

// The resolve run's choice per document: `{ resolutions }`, or one `{ documentId, resolution }`.
function resolutionsOf(run: Run): Map<string, string> | null {
  if (run.action !== "resolve") return null;
  const out = new Map<string, string>();
  const { resolutions, documentId, resolution } = run.options;
  if (resolutions && typeof resolutions === "object" && !Array.isArray(resolutions)) {
    for (const [id, choice] of Object.entries(resolutions)) {
      if (typeof choice === "string") out.set(id, choice);
    }
  }
  if (typeof documentId === "string" && typeof resolution === "string" && !out.has(documentId)) {
    out.set(documentId, resolution);
  }
  return out;
}

const sameDivergence = (item: PublicationItem, next: Record<string, unknown>) =>
  item.state === "diverged" &&
  item.divergence !== null &&
  (["reason", "base", "ours", "theirs"] as const).every(
    (key) => (item.divergence?.[key] ?? null) === (next[key] ?? null),
  );

// An item deleted at the destination whose deletion someone kept (`keepRemote`): unpublished,
// with the divergence that led to it.
const deletionKept = (item: PublicationItem) =>
  item.state === "unpublished" &&
  item.externalId === null &&
  item.divergence?.reason === "remote_deleted" &&
  typeof item.divergence.keptAt === "string";

// Why an item is not out, kept in `divergence` when that is not a person's choice for the whole
// publication: `filtered` by the publication's filter, `left` it (trashed, moved, no longer
// readable), or `refused`, still out there because the destination would not take it down.
const notOut = (reason: "filtered" | "left" | "refused") => ({ reason });

// What only someone publishing on purpose puts out again, not a run started by an edit or a poll.
// The filter is the exception: it is set to put pages out and take them down.
const takenDown = (item: PublicationItem) =>
  (item.state === "unpublished" && item.divergence?.reason !== "filtered") ||
  (item.state === "failed" && item.divergence?.reason === "refused");

// Everything taken down by `unpublish`, so a page added since stays in as well.
const allTakenDown = (items: PublicationItem[]) => {
  const pages = items.filter((i) => !isContainer(i.externalId));
  return (
    pages.length > 0 &&
    pages.every((i) => takenDown(i) && i.divergence?.reason !== "left" && !deletionKept(i))
  );
};

// Documents one run creates from what the destination already has, at most.
const IMPORT_LIMIT = 500;

// Frontmatter values a document's properties can hold; the rest stays behind in the file.
function importable(properties: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (key.length === 0 || key.length > 128) continue;
    const scalar =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (scalar || (Array.isArray(value) && value.every((v) => typeof v === "string"))) {
      out[key] = value;
    }
  }
  return out;
}

type Summary = {
  ok: number;
  published: number;
  imported: number;
  unchanged: number;
  pulled: number;
  diverged: number;
  unpublished: number;
  failed: number;
};

type Step = (
  name: string,
  status: RunStep["status"],
  extra?: Omit<RunStep, "at" | "step" | "status">,
) => void;

type Prepared = {
  item: PublicationItem;
  source: SourceDocument;
  rendered: Rendered;
  localHash: string;
  files: PublishItem["files"];
};

class Runner {
  private readonly summary: Summary = {
    ok: 0,
    published: 0,
    imported: 0,
    unchanged: 0,
    pulled: 0,
    diverged: 0,
    unpublished: 0,
    failed: 0,
  };
  // By `assetKey(documentId, ref)`.
  private assetMap = new Map<string, AssetPlacement>();
  private workspaceDocs: Map<string, string> | null = null;
  private plannedUrls = new Map<string, string>();
  // Documents this run created for what the destination already had.
  private imported = new Set<string>();
  private publishedUrls = new Map<string, string>();
  // Documents whose body this run wrote (pulled): published as of the write, not of the read.
  private pulled = new Set<string>();
  private readonly resolutions: Map<string, string> | null;
  readAt: string | null = null;

  constructor(
    private readonly host: PublishingHost,
    private readonly clock: Clock,
    private readonly run: Run,
    private readonly publication: Publication,
    private readonly connector: AnyConnector,
    private readonly config: Record<string, unknown>,
    private readonly session: Session,
    private readonly step: Step,
  ) {
    this.ids = host.ids ?? randomIds;
    this.resolutions = resolutionsOf(run);
  }

  private readonly ids: Ids;

  private now() {
    return this.clock.now().toISOString();
  }

  async execute(): Promise<Summary> {
    const loadItems = () => this.host.items.list(this.publication.id);
    this.readAt = this.now();
    let items = await loadItems();
    if (this.run.action === "unpublish") {
      await this.takeDown(items);
      return this.summary;
    }
    const automatic = this.run.trigger !== "manual";
    if (automatic && allTakenDown(items)) {
      this.step("taken_down", "skipped");
      return this.summary;
    }
    if (this.run.action === "publish" && this.run.options.import === true) {
      await this.importRemote(items);
      if (this.imported.size > 0) items = await loadItems();
    }
    // A root that stands for the place itself (a repository folder) is not a page there, and
    // neither are the folders made for its directories.
    const container = this.connector.rootIsContainer?.(this.config) === true;
    const folders = new Set(
      items.filter((i) => isContainer(i.externalId)).map((i) => i.documentId),
    );
    // The documents the publication covers that its requester may read, root first.
    const covered = await this.host.documents.scope(this.publication, this.run.requestedBy);
    if (!covered.some((d) => d.id === this.publication.documentId) && (await this.pause(items))) {
      return this.summary;
    }
    const everything = covered.filter((doc) => inFilter(this.publication.filter, doc));
    const docs = everything.filter(
      (d) => !(container && d.id === this.publication.documentId) && !folders.has(d.id),
    );
    const inScope = new Set(docs.map((d) => d.id));
    const only = this.resolutions;
    const sources = await this.sources(
      docs.filter((d) => !only || only.has(d.id)),
      everything,
    );
    await this.prepareLinks(sources, items);
    await this.prepareAssets(sources);

    const byDoc = new Map(items.map((i) => [i.documentId, i]));
    const prepared: Prepared[] = [];
    for (const source of sources) {
      const item =
        byDoc.get(source.id) ?? (await this.host.items.ensure(this.publication, source.id));
      prepared.push(this.prepare(item, source));
    }

    const toPublish: Prepared[] = [];
    for (const p of prepared) {
      // Just imported: the destination's file is the document. Recording what Lydie would render
      // as already published leaves the file as it is until the document changes.
      if (this.imported.has(p.source.id)) {
        if (!(await this.move(p.item, { lastPublishedHash: p.localHash }))) continue;
        if (p.rendered.key !== p.item.externalId) {
          this.step("import_path", "info", {
            documentId: p.source.id,
            detail: { externalId: p.item.externalId, nextPublishWrites: p.rendered.key },
          });
        }
        this.summary.ok++;
        continue;
      }
      try {
        const decision = await this.decide(p);
        if (decision) toPublish.push(decision);
      } catch (error) {
        await this.itemFailed(p.item, error);
      }
    }
    await this.publish(toPublish);

    // Documents that left the publication (trashed, moved out, filtered out, no longer readable).
    if (!only) {
      const gone = items.filter(
        (i) => !inScope.has(i.documentId) || !sources.some((s) => s.id === i.documentId),
      );
      const remove = gone.filter(
        (i) => i.externalId && !isContainer(i.externalId) && i.state !== "unpublished",
      );
      const filtered = new Set(covered.map((d) => d.id));
      await this.unpublish(
        remove.filter((i) => filtered.has(i.documentId)),
        "filtered",
      );
      await this.unpublish(
        remove.filter((i) => !filtered.has(i.documentId)),
        "left",
      );
    }
    return this.summary;
  }

  // Whoever the run is for can no longer read the publication's page: they left, or lost access. That
  // says nothing about its pages, so they stay as they are, except what is in the trash. False when
  // the publication's own page is there: then all of it comes down.
  private async pause(items: PublicationItem[]): Promise<boolean> {
    const root = this.publication.documentId;
    const trashed = await this.host.documents.trashed([root, ...items.map((i) => i.documentId)]);
    if (trashed.has(root)) return false;
    this.step("paused", "skipped", { detail: { reason: "requester_without_access" } });
    const out = items.filter(
      (i) => i.externalId && !isContainer(i.externalId) && i.state !== "unpublished",
    );
    await this.unpublish(
      out.filter((i) => trashed.has(i.documentId)),
      "left",
    );
    return true;
  }

  // Who document changes made by a run are made as: the run's requester (their access), written
  // as the publication.
  private caller(): Promise<RunActor | null> {
    return this.host.actor(this.run, this.publication);
  }

  // Starts from the destination: a document under the root for everything it has that no item
  // points at. Created as the run's requester (their access), written as the publication. A
  // file whose title a document in the folder already has is left to the normal run, where an
  // identical file is adopted and a different one shows as diverged, never as a second document.
  private async importRemote(items: PublicationItem[]): Promise<void> {
    const skipped = (reason: string, externalId?: string) =>
      this.step("import", "skipped", { detail: { reason, ...(externalId ? { externalId } : {}) } });
    const { connector, session, publication } = this;
    if (!session.listRemote || !connector.toDocument || !connector.capabilities.pull) {
      return skipped("This destination cannot be imported from");
    }
    if (!publication.includeSubpages) {
      return skipped("The publication has no subpages to import into");
    }
    const caller = await this.caller();
    if (!caller) return skipped("Whoever asked for the run is gone");
    const known = new Set(items.map((i) => i.externalId).filter((id) => id !== null));
    // Titles already under a parent, read once per parent.
    const titlesByParent = new Map<string, Set<string>>();
    const titlesUnder = async (parentId: string) => {
      let titles = titlesByParent.get(parentId);
      if (!titles) {
        const children = await this.host.documents.childTitles(parentId);
        titles = new Set(children.map((title) => linkKey(title)));
        titlesByParent.set(parentId, titles);
      }
      return titles;
    };
    // Folder documents for the containers files sit in (a repository's directories): made once,
    // found again by their item, never published.
    const folderIds = new Map(
      items.filter((i) => isContainer(i.externalId)).map((i) => [i.externalId!, i.documentId]),
    );
    const folderFor = async (
      folders: NonNullable<ReturnType<NonNullable<AnyConnector["toDocument"]>>["folders"]>,
    ) => {
      let parentId = publication.documentId;
      for (const folder of folders) {
        let id = folderIds.get(folder.externalId);
        if (!id) {
          const title = folder.title.trim().slice(0, 255) || folder.externalId;
          ({ id } = await this.host.documents.create(
            {
              workspaceId: publication.workspaceId,
              parentId,
              title,
              properties: importable(folder.properties),
            },
            caller,
          ));
          await this.host.items.insert({
            id: this.ids.uuid(),
            publicationId: publication.id,
            workspaceId: publication.workspaceId,
            documentId: id,
            state: "published",
            externalId: folder.externalId,
            lastPublishedAt: this.now(),
          });
          folderIds.set(folder.externalId, id);
          this.imported.add(id);
          (await titlesUnder(parentId)).add(linkKey(title));
        }
        parentId = id;
      }
      return parentId;
    };
    let files = 0;
    for (const remote of await session.listRemote()) {
      if (known.has(remote.externalId)) continue;
      if (files >= IMPORT_LIMIT) {
        skipped(`More than ${IMPORT_LIMIT} to import; run again for the rest`);
        break;
      }
      const made = connector.toDocument(remote, this.config);
      const title = made.title.trim().slice(0, 255) || remote.externalId;
      try {
        const parentId = await folderFor(made.folders ?? []);
        const titles = await titlesUnder(parentId);
        if (titles.has(linkKey(title))) {
          skipped("A document with this title is already in the folder", remote.externalId);
          continue;
        }
        const { id: documentId } = await this.host.documents.create(
          {
            workspaceId: publication.workspaceId,
            parentId,
            title,
            properties: importable(made.properties),
            markdown: made.markdown,
          },
          caller,
        );
        await this.host.items.insert({
          id: this.ids.uuid(),
          publicationId: publication.id,
          workspaceId: publication.workspaceId,
          documentId,
          state: "published",
          externalId: remote.externalId,
          externalUrl: remote.url,
          lastRemoteHash: remote.hash,
          lastPublishedContent: remote.content,
          lastRewrites: [],
          lastPublishedAt: this.now(),
        });
        this.imported.add(documentId);
        files++;
        titles.add(linkKey(title));
        this.step("imported", "ok", { documentId, detail: { externalId: remote.externalId } });
        this.summary.imported++;
      } catch (error) {
        const e = asConnectorError(error);
        if (e.retryable) throw e;
        this.step("import_failed", "error", {
          detail: { externalId: remote.externalId, message: e.message },
        });
        this.summary.failed++;
      }
    }
  }

  // `all`: every document of the publication, folders included, for the paths of `docs`.
  private async sources(docs: ScopeDoc[], all: ScopeDoc[]): Promise<SourceDocument[]> {
    const titles = new Map(all.map((d) => [d.id, d.title]));
    const props = new Map(all.map((d) => [d.id, d.properties]));
    // Not merge bases: a pull merges against what was published, not against this read.
    const bodies = await this.host.documents.bodies(docs.map((d) => d.id));
    const out: SourceDocument[] = [];
    for (const doc of docs) {
      const markdown = bodies.get(doc.id);
      if (markdown === undefined) throw new Error(`The body of ${doc.id} is gone`);
      const below = doc.pathIds.slice(1);
      out.push({
        id: doc.id,
        title: doc.title,
        markdown,
        properties: doc.properties,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        path: below.map((id) => titles.get(id) ?? ""),
        parentSlugs: below.map((id) => {
          const slug = props.get(id)?.slug;
          return typeof slug === "string" && slug ? slug : slugify(titles.get(id) ?? "");
        }),
      });
    }
    return out;
  }

  private async prepareLinks(sources: SourceDocument[], items: PublicationItem[]) {
    for (const source of sources) {
      const url = this.connector.plannedUrl?.(source, this.config);
      if (url) this.plannedUrls.set(source.id, url);
    }
    for (const item of items)
      if (item.externalUrl) this.publishedUrls.set(item.documentId, item.externalUrl);
    // Other publications to the same connection make their documents linkable too.
    const others = await this.host.links.publishedUrls(
      this.publication.connectionId,
      this.publication.id,
    );
    for (const [documentId, url] of others) {
      if (!this.publishedUrls.has(documentId)) this.publishedUrls.set(documentId, url);
    }
  }

  private async resolveLink(target: string): Promise<string | null> {
    if (!this.workspaceDocs) {
      const rows = await this.host.documents.linkTargets(this.publication.workspaceId);
      this.workspaceDocs = new Map();
      for (const row of rows) {
        if (!this.workspaceDocs.has(linkKey(row.title))) {
          this.workspaceDocs.set(linkKey(row.title), row.id);
        }
        this.workspaceDocs.set(row.id.toLowerCase(), row.id);
      }
    }
    const name = target.replace(COLLECTION, "");
    const id =
      this.workspaceDocs.get(linkKey(target)) ??
      this.workspaceDocs.get(linkKey(name)) ??
      this.workspaceDocs.get(name.toLowerCase());
    if (!id) return null;
    return this.plannedUrls.get(id) ?? this.publishedUrls.get(id) ?? null;
  }

  private linkCache = new Map<string, string | null>();
  private titles = new Map<string, string>();

  private async prepareAssets(sources: SourceDocument[]) {
    // Links are resolved up front, so render() can stay synchronous.
    const named = new Set<string>();
    for (const source of sources) {
      for (const link of extract(source.markdown).links) {
        if (link.kind === "wikilink" || link.kind === "embed" || link.kind === "markdown") {
          if (!this.linkCache.has(link.target)) {
            this.linkCache.set(link.target, await this.resolveLink(link.target));
            const id = link.target.replace(COLLECTION, "").toLowerCase();
            if (isUuid(id)) named.add(id);
          }
        }
      }
    }
    if (named.size > 0) {
      const { workspaceId } = this.publication;
      const found = await this.host.documents.titles?.(
        workspaceId,
        [...named],
        this.run.requestedBy,
      );
      for (const [id, title] of found ?? []) this.titles.set(id, title);
    }
    // Per document: a name means that document's own file first, so two pages can each embed
    // their own `image.png`.
    const refsOf = new Map<string, Set<string>>();
    for (const source of sources) {
      const refs = new Set(assetRefs(source.markdown));
      for (const value of Object.values(source.properties)) {
        if (typeof value === "string" && (attachmentIdIn(value) || looksLikeFile(value))) {
          refs.add(value);
        }
      }
      if (refs.size) refsOf.set(source.id, refs);
    }
    if (refsOf.size === 0) return;
    const docIds = new Set(sources.map((s) => s.id));
    const rows = await this.host.assets.attachments(this.publication.workspaceId);
    // Only attachments of documents in this publication, or workspace files.
    const usable = rows
      .filter((a) => a.documentId === null || docIds.has(a.documentId))
      // Newest first, as attachmentForPage prefers them: ids are in the order they were made.
      .sort((a, b) => (a.attachmentId < b.attachmentId ? 1 : -1));
    const placedById = new Map<string, Promise<AssetPlacement | null>>();
    for (const [documentId, refs] of refsOf) {
      for (const ref of refs) {
        const id = attachmentIdIn(ref);
        const name = ref.split("/").pop()!;
        const row = id
          ? usable.find((a) => a.attachmentId === id)
          : attachmentForPage(
              usable.filter((a) => a.filename === name || a.filename === decodeURIComponent(name)),
              documentId,
            );
        if (!row) {
          this.step("asset", "skipped", {
            documentId,
            detail: { ref, reason: "not found or not readable" },
          });
          continue;
        }
        const asset: AssetRef = {
          attachmentId: row.attachmentId,
          filename: row.filename,
          contentType: row.contentType,
          sha256: row.sha256,
          size: row.size,
        };
        let placing = placedById.get(asset.attachmentId);
        if (!placing) placedById.set(asset.attachmentId, (placing = this.placeAsset(asset)));
        try {
          const placed = await placing;
          if (placed) this.assetMap.set(assetKey(documentId, ref), placed);
          else
            this.step("asset", "skipped", {
              documentId,
              detail: { ref, reason: "no link to it here" },
            });
        } catch (error) {
          const e = asConnectorError(error);
          if (e.retryable) throw e;
          this.step("asset", "error", { documentId, detail: { ref, message: e.message } });
        }
      }
    }
  }

  private async placeAsset(asset: AssetRef) {
    switch (this.connector.capabilities.assets) {
      case "files": {
        const target = this.connector.assetTarget!(asset, this.config);
        return { url: target.url, id: null, path: target.path, ref: asset };
      }
      case "upload": {
        const known = await this.host.assets.uploaded(this.publication.connectionId, asset.sha256);
        if (known) return { url: known.url, id: known.id, ref: asset };
        const bytes = await this.host.assets.blob.get(asset.sha256);
        if (!bytes || !this.session.uploadAsset) {
          throw new ConnectorError("invalid", `Attachment ${asset.filename} has no stored bytes`);
        }
        const uploaded = await this.session.uploadAsset({ ...asset, bytes });
        await this.host.assets.recordUpload(this.publication.connectionId, asset.sha256, uploaded);
        this.step("asset", "ok", { detail: { filename: asset.filename, uploaded: true } });
        return { url: uploaded.url, id: uploaded.id, ref: asset };
      }
      case "link": {
        const url = this.host.assets.linkUrl?.(asset) ?? null;
        return url ? { url, id: null, ref: asset } : null;
      }
    }
  }

  private prepare(item: PublicationItem, source: SourceDocument): Prepared {
    const used = new Set<string>();
    const rendered = this.connector.render(source, this.config, {
      resolveLink: (target) => this.linkCache.get(target) ?? null,
      titleOf: (id) => this.titles.get(id) ?? null,
      assetUrl: (ref) => {
        const asset = this.assetMap.get(assetKey(source.id, ref));
        if (asset) used.add(ref);
        return asset?.url ?? null;
      },
      assetId: (ref) => {
        const asset = this.assetMap.get(assetKey(source.id, ref));
        if (asset) used.add(ref);
        return asset?.id ?? null;
      },
    });
    const files: PublishItem["files"] = [];
    const fileHashes: string[] = [];
    for (const ref of used) {
      const asset = this.assetMap.get(assetKey(source.id, ref))!;
      if (asset.path) {
        files.push({ path: asset.path, bytes: new Uint8Array() });
        fileHashes.push(`${asset.path}:${asset.ref.sha256}`);
      }
    }
    // What "changed since it was published" is measured on. Normally the rendering. For
    // connectors that update in place (`rebase`: files), the document itself: a file is only
    // rewritten because someone changed its document, never because the rendering came out
    // differently (a link that resolves now that its target exists).
    const localHash = sha256(
      stableJson(
        this.connector.rebase
          ? {
              key: rendered.key,
              title: source.title,
              markdown: source.markdown,
              properties: source.properties,
              config: this.config,
              files: fileHashes.sort(),
            }
          : { content: rendered.content, payload: rendered.payload, files: fileHashes.sort() },
      ),
    );
    return { item, source, rendered, localHash, files };
  }

  // What to write over `base`, the destination's content as of the last sync: connectors that
  // can, keep what the document did not change (a file's frontmatter as written).
  private rebased(p: Prepared, base: string | null): Prepared {
    if (!this.connector.rebase || base === null) return p;
    const rendered = this.connector.rebase({
      rendered: p.rendered,
      doc: p.source,
      base,
      config: this.config,
      render: (doc) =>
        this.connector.render(doc, this.config, {
          resolveLink: (target) => this.linkCache.get(target) ?? null,
          titleOf: (id) => this.titles.get(id) ?? null,
          assetUrl: (ref) => this.assetMap.get(assetKey(p.source.id, ref))?.url ?? null,
          assetId: (ref) => this.assetMap.get(assetKey(p.source.id, ref))?.id ?? null,
        }),
    });
    return { ...p, rendered };
  }

  private async loadFiles(p: Prepared): Promise<PublishItem["files"]> {
    const out: PublishItem["files"] = [];
    for (const file of p.files) {
      const asset = [...this.assetMap.values()].find((a) => a.path === file.path)!;
      const bytes = await this.host.assets.blob.get(asset.ref.sha256);
      if (bytes) out.push({ path: file.path, bytes });
    }
    return out;
  }

  private toPublishItem(p: Prepared, externalId: string | null, files = p.files): PublishItem {
    return { documentId: p.source.id, externalId, rendered: p.rendered, files };
  }

  // Writes the item only if no one moved it since this run read it, and keeps `item` in step
  // with what was written. False: the item is left to whoever moved it.
  private async move(item: PublicationItem, patch: ItemPatch): Promise<boolean> {
    if (await this.host.items.update(item.id, patch, expectedStates(item))) {
      Object.assign(item, patch);
      return true;
    }
    this.changedElsewhere(item);
    return false;
  }

  private changedElsewhere(item: PublicationItem) {
    this.step("item_changed", "skipped", { documentId: item.documentId });
  }

  // Compares the destination with what we would write. Returns the item if it needs a write.
  private async decide(prepared: Prepared): Promise<Prepared | null> {
    const p = prepared.item.externalId
      ? this.rebased(prepared, prepared.item.lastPublishedContent)
      : prepared;
    const { item, rendered } = p;
    const resolution = this.resolutions?.get(item.documentId) ?? null;
    const force = this.run.options.force === true || resolution === "overwrite";
    if (takenDown(item) && this.run.trigger !== "manual") {
      this.step(deletionKept(item) ? "deleted_there" : "taken_down", "skipped", {
        documentId: item.documentId,
      });
      this.summary.unchanged++;
      this.summary.ok++;
      return null;
    }
    const expected = this.connector.hash(rendered);
    const canRead = this.connector.capabilities.remoteState;
    let remote: RemoteState | null = null;
    let externalId = item.externalId;

    if (canRead && externalId && this.session.fetchRemote) {
      remote = await this.session.fetchRemote({ documentId: item.documentId, externalId });
      if (!remote && externalId !== rendered.key && this.session.findExisting) {
        remote = await this.session.findExisting(this.toPublishItem(p, null));
      }
      if (!remote && item.state !== "unpublished" && resolution === "keepRemote") {
        await this.keepDeleted(item);
        return null;
      }
      if (!remote && item.state !== "unpublished" && !force) {
        await this.diverge(p, {
          reason: "remote_deleted",
          base: item.lastPublishedContent,
          theirs: null,
        });
        return null;
      }
      if (!remote) externalId = null;
    } else if (canRead && !externalId && this.session.findExisting) {
      remote = await this.session.findExisting(this.toPublishItem(p, null));
      if (remote) {
        if (remote.hash === expected || item.pendingSince) {
          // Ours: a create that crashed before it was recorded, or an identical file.
          externalId = remote.externalId;
          this.step("adopt", "ok", { documentId: item.documentId, detail: { externalId } });
          if (!(await this.move(item, { externalId, externalUrl: remote.url }))) return null;
        } else if (!force) {
          await this.diverge(p, { reason: "exists", base: null, theirs: remote.content });
          return null;
        } else {
          externalId = remote.externalId;
        }
      }
    }

    const localChanged = p.localHash !== item.lastPublishedHash;
    const inSync = remote !== null && remote.hash === expected;
    // The destination already has exactly this: our own write before a crash (the pending hash),
    // an unchanged document, or an identical file found on first publish. A changed status or
    // term list is not in the remote hash, so other local changes still write.
    if (
      remote &&
      inSync &&
      item.state !== "unpublished" &&
      // A file is all there is to it: when the destination has exactly these bytes, there is
      // nothing to write whatever else changed.
      (this.connector.rebase !== undefined ||
        item.pendingHash === p.localHash ||
        !localChanged ||
        !item.lastPublishedHash)
    ) {
      if (item.lastPublishedHash !== p.localHash || item.state !== "published") {
        const recorded = await this.recordPublished(p, {
          externalId: remote.externalId,
          url: remote.url ?? item.externalUrl,
          remoteHash: remote.hash,
        });
        if (!recorded) return null;
        this.step("in_sync", "ok", { documentId: item.documentId });
        this.summary.published++;
      } else {
        this.step("unchanged", "skipped", { documentId: item.documentId });
        this.summary.unchanged++;
      }
      this.summary.ok++;
      return null;
    }

    const remoteChanged =
      remote !== null &&
      !inSync &&
      item.lastRemoteHash !== null &&
      remote.hash !== item.lastRemoteHash;

    if (remote && remoteChanged && !force) {
      if (resolution === "keepRemote") {
        const kept = await this.move(item, {
          state: "published",
          lastRemoteHash: remote.hash,
          lastPublishedContent: remote.content,
          lastPublishedHash: p.localHash,
          divergence: null,
          lastError: null,
        });
        if (!kept) return null;
        this.step("keep_remote", "ok", { documentId: item.documentId });
        this.summary.ok++;
        return null;
      }
      const canPull = this.connector.capabilities.pull && this.connector.toSource !== undefined;
      if (canPull && (resolution === "pull" || !localChanged)) {
        return this.pull(p, remote);
      }
      await this.diverge(p, {
        reason: localChanged ? "both_changed" : "remote_changed",
        base: item.lastPublishedContent,
        theirs: remote.content,
      });
      return null;
    }

    if (
      !localChanged &&
      !force &&
      (item.state === "published" || item.state === "updated_pending")
    ) {
      if (
        item.state !== "published" &&
        !(await this.move(item, { state: "published", divergence: null, lastError: null }))
      ) {
        return null;
      }
      this.step("unchanged", "skipped", { documentId: item.documentId });
      this.summary.unchanged++;
      this.summary.ok++;
      return null;
    }
    return { ...p, item: { ...item, externalId } };
  }

  // Remote edits, document unchanged (or the person chose "pull"): merge them into the body.
  private async pull(p: Prepared, remote: RemoteState): Promise<Prepared | null> {
    const { item } = p;
    const rewrites = item.lastRewrites ?? [];
    const theirs = this.connector.toSource!(remote.content, rewrites, this.config);
    const base = item.lastPublishedContent
      ? this.connector.toSource!(item.lastPublishedContent, rewrites, this.config).markdown
      : null;
    const result = await this.host.documents.mergeBody(
      item.documentId,
      { markdown: theirs.markdown, base },
      `system:publication.${this.publication.id}`,
    );
    if (result.status === "conflict" || result.status === "unknown_base") {
      await this.diverge(p, {
        reason: "pull_conflict",
        base: item.lastPublishedContent,
        theirs: remote.content,
      });
      return null;
    }
    this.pulled.add(item.documentId);
    const meta = await this.pullProperties(p, remote);
    this.step("pulled", "ok", {
      documentId: item.documentId,
      detail: { status: result.status, merged: result.status === "applied" && result.merged },
    });
    this.summary.pulled++;
    // Render the merged document over what the destination has now: identical → in sync, and
    // nothing is written back; otherwise publish the merge.
    const merged = this.rebased(
      this.prepare(
        { ...item, lastRemoteHash: remote.hash },
        { ...p.source, ...meta, markdown: result.markdown },
      ),
      remote.content,
    );
    // Nothing of ours to add to their text: the destination already has the result, whatever
    // the rendering would make of its formatting.
    const theirsOnly =
      p.localHash === item.lastPublishedHash &&
      result.markdown.trimEnd() === theirs.markdown.trimEnd();
    if (theirsOnly || this.connector.hash(merged.rendered) === remote.hash) {
      const recorded = await this.recordPublished(merged, {
        externalId: remote.externalId,
        url: remote.url ?? item.externalUrl,
        remoteHash: remote.hash,
        content: remote.content,
      });
      if (recorded) this.summary.ok++;
      return null;
    }
    return { ...merged, item: { ...merged.item, externalId: remote.externalId } };
  }

  // The title and properties a remote edit changed (a file's frontmatter), applied to the
  // document, so the next rendering does not put the old values back. Returns the document's
  // title and properties as they are after it.
  private async pullProperties(
    p: Prepared,
    remote: RemoteState,
  ): Promise<{ title: string; properties: Record<string, unknown> }> {
    const current = { title: p.source.title, properties: p.source.properties };
    const { item } = p;
    if (!this.connector.toDocument || item.lastPublishedContent === null) return current;
    const at = (content: string) => this.connector.toDocument!({ ...remote, content }, this.config);
    const base = at(item.lastPublishedContent);
    const theirs = at(remote.content);
    const baseProps = importable(base.properties);
    const theirProps = importable(theirs.properties);
    const set: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(theirProps)) {
      if (JSON.stringify(baseProps[key]) !== JSON.stringify(value)) set[key] = value;
    }
    const unset = Object.keys(baseProps).filter((key) => !(key in theirProps));
    const title = theirs.title !== base.title ? theirs.title.trim().slice(0, 255) : null;
    if (Object.keys(set).length === 0 && unset.length === 0 && !title) return current;
    const caller = await this.caller();
    if (!caller) return current;
    try {
      if (Object.keys(set).length > 0 || unset.length > 0) {
        await this.host.documents.setProperties(item.documentId, set, unset, caller);
      }
      if (title) await this.host.documents.rename(item.documentId, title, caller);
    } catch (error) {
      const e = asConnectorError(error);
      if (e.retryable) throw e;
      this.step("pull_properties_failed", "error", {
        documentId: item.documentId,
        detail: { message: e.message },
      });
      return current;
    }
    const properties = { ...current.properties, ...set };
    for (const key of unset) delete properties[key];
    return { title: title ?? current.title, properties };
  }

  private async diverge(
    p: Prepared,
    info: { reason: string; base: string | null; theirs: string | null },
  ) {
    const ours = p.rendered.content;
    const merge =
      info.base !== null && info.theirs !== null ? merge3(info.base, ours, info.theirs) : null;
    const divergence: Record<string, unknown> = {
      reason: info.reason,
      base: info.base,
      ours,
      theirs: info.theirs,
      clean: merge?.clean ?? false,
      conflicts: merge && !merge.clean ? merge.conflicts : [],
      marked:
        merge && !merge.clean
          ? merge.marked
              .replace(/<<<<<<< editor/g, "<<<<<<< lydie")
              .replace(/>>>>>>> disk/g, ">>>>>>> remote")
          : null,
      detectedAt: this.now(),
    };
    // Found again as it was: the proposal made then still stands.
    if (sameDivergence(p.item, divergence)) {
      this.step("diverged", "skipped", {
        documentId: p.item.documentId,
        detail: { reason: info.reason, pullRequest: p.item.divergence?.pullRequest ?? null },
      });
      this.summary.diverged++;
      this.summary.ok++;
      return;
    }
    // A pull request for a deleted file would put it back: nothing is proposed for a deletion,
    // it waits for a resolve.
    if (
      info.reason !== "remote_deleted" &&
      this.connector.capabilities.conflicts === "pullRequest" &&
      this.session.propose
    ) {
      try {
        const proposal = await this.session.propose(
          this.toPublishItem(p, p.item.externalId, await this.loadFiles(p)),
          {
            title: `Update "${p.rendered.title}" from Lydie`,
            body:
              "This file changed here and in Lydie since it was last published, so Lydie did not " +
              "overwrite it. This pull request has the Lydie version; merge it, or resolve the " +
              "publication in Lydie.",
          },
        );
        divergence.pullRequest = proposal.url;
        divergence.branch = proposal.ref;
      } catch (error) {
        const e = asConnectorError(error);
        if (e.retryable) throw e;
        divergence.proposeError = e.message;
      }
    }
    if (!(await this.move(p.item, { state: "diverged", divergence, lastError: null }))) return;
    this.step("diverged", "info", {
      documentId: p.item.documentId,
      detail: { reason: info.reason, pullRequest: divergence.pullRequest ?? null },
    });
    this.summary.diverged++;
    this.summary.ok++;
  }

  // "Keep remote" on a deletion there: recorded as unpublished, the way unpublishing a deleted
  // file is, with the divergence kept as the reason. Nothing is written there, and the document
  // stays.
  private async keepDeleted(item: PublicationItem) {
    const kept = await this.move(item, {
      state: "unpublished",
      externalId: null,
      externalUrl: null,
      lastRemoteHash: null,
      lastPublishedHash: null,
      pendingSince: null,
      pendingHash: null,
      divergence: {
        reason: "remote_deleted",
        detectedAt: item.divergence?.detectedAt ?? null,
        keptAt: this.now(),
      },
      lastError: null,
    });
    if (!kept) return;
    this.step("keep_remote", "ok", { documentId: item.documentId, detail: { deleted: true } });
    this.summary.unpublished++;
    this.summary.ok++;
  }

  private async recordPublished(
    p: Prepared,
    result: { externalId: string; url: string | null; remoteHash: string; content?: string },
  ): Promise<boolean> {
    return this.move(p.item, {
      state: "published",
      externalId: result.externalId,
      externalUrl: result.url,
      lastPublishedHash: p.localHash,
      lastPublishedAt: this.pulled.has(p.source.id) ? this.now() : (this.readAt ?? this.now()),
      lastRemoteHash: result.remoteHash,
      lastPublishedContent: result.content ?? p.rendered.content,
      lastRewrites: p.rendered.rewrites,
      pendingSince: null,
      pendingHash: null,
      divergence: null,
      lastError: null,
    });
  }

  private async publish(wanted: Prepared[]) {
    if (wanted.length === 0) return;
    // Markers first, in their own commits: a crash after the remote write but before recording
    // it leaves them, and the retry looks for the item instead of creating another.
    const markers = wanted.map((p) => ({
      id: p.item.id,
      patch: {
        state: "publishing",
        pendingSince: p.item.externalId ? p.item.pendingSince : this.now(),
        pendingHash: p.localHash,
        ...(takenDown(p.item) ? { divergence: null } : {}),
      } satisfies ItemPatch,
      from: expectedStates(p.item),
    }));
    let marked: boolean[] = [];
    if (this.host.items.updateMany) marked = await this.host.items.updateMany(markers);
    else for (const m of markers) marked.push(await this.host.items.update(m.id, m.patch, m.from));
    const batch: Prepared[] = [];
    for (const [i, p] of wanted.entries()) {
      if (marked[i]) {
        Object.assign(p.item, markers[i]!.patch);
        batch.push(p);
      } else this.changedElsewhere(p.item);
    }
    if (batch.length === 0) return;
    const loaded = await Promise.all(
      batch.map(async (p) => ({
        p,
        item: this.toPublishItem(p, p.item.externalId, await this.loadFiles(p)),
      })),
    );
    // Static sites take every file in one commit; APIs get one request per item, so one failure
    // does not lose the others.
    const groups =
      this.connector.capabilities.format === "markdown" ? [loaded] : loaded.map((l) => [l]);
    for (const group of groups) {
      try {
        const results = await this.session.publish(group.map((g) => g.item));
        for (const result of results) {
          const p = group.find((g) => g.p.source.id === result.documentId)?.p;
          if (!p || !(await this.recordPublished(p, result))) continue;
          this.step("published", "ok", {
            documentId: result.documentId,
            detail: { externalId: result.externalId, url: result.url },
          });
          this.summary.published++;
          this.summary.ok++;
        }
        // Unconfirmed writes fail their item and keep its marker: the next run looks for what
        // they made.
        for (const { p } of group) {
          if (!results.some((r) => r.documentId === p.source.id)) {
            await this.itemFailed(
              p.item,
              new ConnectorError("remote", "The destination did not confirm this write", {
                retryable: false,
              }),
            );
          }
        }
      } catch (error) {
        const e = asConnectorError(error);
        if (e.retryable) throw e;
        for (const { p } of group) await this.itemFailed(p.item, e);
      }
    }
  }

  // Someone took the publication down: what is out there goes, and what is not (never published,
  // failed, filtered out) is recorded as taken down too, so no automatic run puts it out later.
  private async takeDown(items: PublicationItem[]) {
    const pages = items.filter((i) => !isContainer(i.externalId));
    await this.unpublish(pages.filter((i) => i.externalId && i.state !== "unpublished"));
    if (pages.length === 0) {
      const container = this.connector.rootIsContainer?.(this.config) === true;
      const folders = new Set(items.map((i) => i.documentId));
      const docs = await this.host.documents.scope(this.publication, this.run.requestedBy);
      const doc = docs.find(
        (d) => !(container && d.id === this.publication.documentId) && !folders.has(d.id),
      );
      if (doc) pages.push(await this.host.items.ensure(this.publication, doc.id));
    }
    for (const item of pages) {
      if (item.state !== "unpublished") {
        if (item.externalId) continue;
        // A create that crashed: only a run that publishes looks for what it made.
        if (item.pendingSince) {
          const error = new ConnectorError(
            "remote",
            "It may still be there: publish, then unpublish",
          );
          await this.itemFailed(item, error, notOut("refused"));
          continue;
        }
      } else if (item.divergence === null) continue;
      await this.move(item, { state: "unpublished", divergence: null, lastError: null });
    }
  }

  // `why`: the page left the publication; without it, someone took the publication down.
  private async unpublish(items: PublicationItem[], why?: "filtered" | "left") {
    if (items.length === 0) return;
    try {
      await this.session.unpublish(
        items.map((i) => ({ documentId: i.documentId, externalId: i.externalId! })),
      );
    } catch (error) {
      const e = asConnectorError(error);
      if (e.retryable) throw e;
      for (const item of items) await this.itemFailed(item, e, notOut("refused"));
      return;
    }
    const deletes = this.connector.capabilities.unpublish === "delete";
    for (const item of items) {
      const state: ItemState = "unpublished";
      // A post back in draft: what it is now, so the next run does not take our own change for
      // an edit made there.
      const remote =
        !deletes && this.connector.capabilities.remoteState && this.session.fetchRemote
          ? await this.session
              .fetchRemote({ documentId: item.documentId, externalId: item.externalId! })
              .catch(() => null)
          : null;
      const moved = await this.move(item, {
        state,
        // A deleted file or notified receiver has nothing to update later; a draft post does.
        ...(deletes ? { externalId: null, externalUrl: null, lastRemoteHash: null } : {}),
        ...(remote ? { lastRemoteHash: remote.hash, lastPublishedContent: remote.content } : {}),
        lastPublishedHash: null,
        divergence: why ? notOut(why) : null,
        lastError: null,
      });
      if (!moved) continue;
      this.step("unpublished", "ok", { documentId: item.documentId });
      this.summary.unpublished++;
      this.summary.ok++;
    }
  }

  private async itemFailed(
    item: PublicationItem,
    error: unknown,
    divergence?: Record<string, unknown>,
  ) {
    const e = asConnectorError(error);
    if (e.retryable) throw e;
    const moved = await this.move(item, {
      state: "failed",
      lastError: { kind: e.kind, message: e.message, status: e.status ?? null },
      ...(divergence ? { divergence } : {}),
    });
    if (!moved) return;
    this.step("item_failed", "error", {
      documentId: item.documentId,
      detail: { kind: e.kind, message: e.message },
    });
    this.summary.failed++;
  }
}
