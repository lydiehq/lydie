import {
  actorRef,
  hasScope,
  LYDIE_VERSION,
  LydieError,
  operations as defaultRegistry,
  personBehind,
  redactInput,
} from "@lydie/contract";
import type {
  Actor,
  AnyOperation,
  EventDataOf,
  EventType,
  InputOf,
  InverseStep,
  LydieEvent,
  Operations,
  OutputOf,
  ParsedInputOf,
  Registry,
  SchemaRewrite,
  Scope,
} from "@lydie/contract";
import { z } from "zod";

import { activityDrafts, writeActivity } from "./activity.ts";
import type { ActivityDraft, ActivityHint } from "./activity.ts";
import {
  AUTOMATION_KEY,
  automationMarkOf,
  enabledAutomations,
  MAX_AUTOMATION_DEPTH,
  runActions,
  triggers,
} from "./database/automations.ts";
import type {
  ActionSource,
  AutomationBy,
  AutomationMark,
  RowChange,
} from "./database/automations.ts";
import { templatesOf } from "./database/view.ts";
import { docPrepares } from "./handlers/doc.ts";
import { coreHandlers } from "./handlers/index.ts";
import { createHistory, touchesOf } from "./history.ts";
import type { History, HistoryStep } from "./history.ts";
import { isWhole, noted, noteWrites } from "./places.ts";
import type { Notes, Written } from "./places.ts";
import type {
  Blob,
  Clock,
  Db,
  DbRead,
  DbTx,
  Events,
  Exports,
  HistoryRow,
  Ids,
  Search,
  VersionsPort,
} from "./ports.ts";
import { forgetRelationKeys } from "./property-links.ts";
import { extract as defaultExtract } from "./text.ts";
import type { Extract, ExtractedLink } from "./text.ts";
import {
  authorsIn,
  checkFound,
  checkTaken,
  createAuthors,
  createGuard,
  foundBy,
  guardIn,
  isUndone,
  madeIn,
  takesAway,
  UNDO_KEY,
  withLeft,
} from "./undo-guard.ts";
import type { Guard, Theirs, Tidied } from "./undo-guard.ts";
import { uuid } from "./uuid.ts";

type BaseContext = {
  actor: Actor;
  // The agent session (MCP connection, CLI run) the operation runs in, if any.
  sessionId: string | null;
  // Of the person, where the runtime is on their device.
  timeZone?: string | undefined;
  search: Search;
  blob: Blob | undefined;
  exports: Exports | undefined;
  versions: VersionsPort | undefined;
  ids: Ids;
  extract: Extract;
  /** @deprecated Use `extract(markdown).links`. */
  extractLinks: (markdown: string) => ExtractedLink[];
};

export type QueryContext = BaseContext & {
  tx: DbRead;
  // When it runs, by the runtime's clock. Absent only in a context a backend makes itself.
  now?: string;
  // What the operation's prepare step returned (`Prepare`), if it has one.
  prepared?: unknown;
  // Whether the caller holds a scope beyond the operation's own: a composite's steps are not
  // checked, so one with a narrow scope asks before it goes past what that scope says.
  may?(scope: Scope): boolean;
  // How far a long query has got (workspace.export), from `ExecuteOptions.onProgress`.
  progress?: (progress: { done: number; total: number }) => void;
};

export type MutationContext = BaseContext & {
  tx: DbTx;
  // What the operation's prepare step returned (`Prepare`), if it has one.
  prepared?: unknown;
  // The change was made where the data is kept (a hosted restore through `VersionsPort.restore`):
  // it is journaled here but not queued for upload, which would make it again.
  ranRemotely?(): void;
  // One timestamp per transaction, so every row it touches agrees.
  now: string;
  // When the change was made: earlier than `now` for one a device uploads later.
  madeAt: string;
  // An undo or redo, on the device or replayed: it puts back what was there, as it was.
  undoing: boolean;
  // `actorRef(actor)`, for `createdBy`/`updatedBy`.
  actorRef: string;
  // Id of the operation log entry; events carry it.
  operationId: string;
  // Shared by every operation of one transaction (one undo step).
  groupId: string;
  // Queue an event; it is published after the transaction commits. It is also written to the
  // activity log; `activity` adds what the event cannot say (see `ActivityHint`).
  emit<T extends EventType>(
    type: T,
    workspaceId: string,
    data: EventDataOf<T>,
    activity?: ActivityHint,
  ): void;
  // Record values the client resolved (minted ids, sort keys) into the logged input, so the server
  // replays the same operation instead of re-deciding them.
  pin(values: Record<string, unknown>): void;
  // Runs writes that put things in order and are nobody's edit (`ExecuteOptions.tidies`).
  tidy(write: () => Promise<void>): Promise<void>;
  // Record an operation that undoes (part of) this one. Undo runs them in reverse order of
  // recording, as ordinary operations. Required for operations declared `undo: "inverse"`.
  inverse(op: string, input: unknown, options?: { rewrite?: SchemaRewrite }): void;
  // The schema rewrite this execution belongs to: set while undoing (or redoing) one, from the
  // journal's inverse step. Never set from an operation's input.
  readonly rewrite?: SchemaRewrite;
  // What the history journal records as this operation's input, when the input itself is large
  // and something smaller says the same (a body edit instead of the whole body). It must be a valid
  // input of the operation. The upload queue still gets the real input.
  journal?(input: Record<string, unknown>): void;
  // Run another mutation inside this transaction (composite operations only). It is logged on its
  // own; the composite is not. `keep`: undoing the composite leaves this step's change in place.
  exec(
    op: string,
    input: unknown,
    options?: { rewrite?: SchemaRewrite; undo?: boolean; keep?: boolean },
  ): Promise<unknown>;
  // As `QueryContext.may`.
  may?(scope: Scope): boolean;
  // Run after the transaction commits (side effects that cannot roll back, e.g. deleting bytes).
  afterCommit(fn: () => void | Promise<void>): void;
  // A page was added to a collection or its values changed: the collection's automations may
  // run once the operation's own work is done (see `database/automations.ts`).
  rowChanged?(change: RowChange): void;
  // Runs a button's actions on a page as steps of this operation (composite only).
  runActions?(
    by: AutomationBy,
    source: ActionSource,
    actions: readonly import("@lydie/contract").AutomationAction[],
  ): Promise<{ changed: string[]; created: string[] }>;
};

export type Handler<O extends AnyOperation> = (
  ctx: O["kind"] extends "query" ? QueryContext : MutationContext,
  input: ParsedInputOf<O>,
) => Promise<z.input<O["output"]>>;

export type Handlers<R extends Registry> = { [K in keyof R]?: Handler<R[K]> };

// Work an operation does before its transaction, so the database is not held while a provider
// reads its own storage or the network (version history). Its result is `ctx.prepared`. Inside
// `runtime.transaction` and composite steps it runs in the open transaction instead.
export type PrepareContext = {
  versions: VersionsPort | undefined;
  now: string;
  read<T>(fn: (tx: DbRead) => Promise<T>): Promise<T>;
};

export type Prepare<O extends AnyOperation> = (
  ctx: PrepareContext,
  input: ParsedInputOf<O>,
) => Promise<unknown>;

export type Prepares<R extends Registry> = { [K in keyof R]?: Prepare<R[K]> };

type Namespaces<R> = keyof R & string extends infer K
  ? K extends `${infer N}.${string}`
    ? N
    : never
  : never;

// `ops.doc.move(input)`: one typed function per operation, grouped by the id's namespace.
export type OpsProxy<R extends Registry> = {
  readonly [N in Namespaces<R>]: {
    readonly [K in keyof R & `${N}.${string}` as K extends `${N}.${infer M}` ? M : never]: (
      input: InputOf<R[K]>,
    ) => Promise<OutputOf<R[K]>>;
  };
};

export type ExecuteOptions = {
  actor?: Actor;
  // Granted scopes. "*" grants everything (the local default). Locally this is advisory: the core
  // re-checks every uploaded operation with real permissions.
  scopes?: readonly Scope[] | "*";
  // Agent session id, recorded on every log entry so the session can be listed and undone.
  sessionId?: string;
  // Undo stack to record on (a window or tab id). Default "default"; for `as()` actors
  // `actor:<ActorRef>`, so an agent's changes never land on the user's Cmd+Z.
  scope?: string;
  // false: do not put this on an undo stack (still journaled, so session undo works). Use it for
  // body saves from the editor, which has its own text history.
  history?: boolean;
  // false: write nothing to the activity log, for every operation of this execution or
  // transaction, composite steps included (a new workspace's Getting started page). Still
  // journaled, logged and published.
  activity?: boolean;
  // Merge into the previous undo step if it has the same key and is recent (typing in a title).
  coalesce?: string;
  // A name to undo this step by (`history.undo(scope, step)`), whatever was done since. Not for one that
  // makes or restores something: undoing that takes along whatever was put there since.
  step?: string;
  // Undo step label; defaults to the operation summary.
  label?: string;
  // Progress of a long query (workspace.export: entries written of all entries).
  onProgress?: (progress: { done: number; total: number }) => void;
  // This is an entry of an operation log being replayed (the hosted core applying an upload):
  // what its input says automations did on the device that made it is trusted, and they are not
  // run again (their steps are entries of the log too).
  replay?: boolean;
  // When that entry was made (its `createdAt`). Default: now.
  madeAt?: string;
  // The host putting in order what was just written, for a reason of its own (a title no file can have):
  // the row keeps its author and the time it was changed, and an undo of the change before still knows
  // it. Not for what comes from elsewhere, which an undo must not take away.
  tidies?: boolean;
};

export type RuntimeConfig<R extends Registry = Operations> = {
  db: Db;
  search: Search;
  actor: Actor;
  scopes?: readonly Scope[] | "*";
  blob?: Blob;
  // Where workspace.export puts the zip.
  exports?: Exports;
  // Version history of bodies (doc.listVersions, doc.getVersion, doc.restoreVersion).
  versions?: VersionsPort;
  events?: Events;
  clock?: Clock;
  // Whose days queries and new pages go by when a caller does not say. A function, as a device
  // travels. Absent: UTC for times, this machine's day for "today".
  timeZone?: () => string;
  ids?: Ids;
  registry?: R;
  // Merged over the core handlers. Every operation in the registry must end up with a handler.
  handlers?: Handlers<R>;
  // Body analysis (links, block ids, headings, tags, plain text). Pass @lydie/markdown's.
  extract?: Extract;
  /** @deprecated Pass `extract`. Used for links only when `extract` is not given. */
  extractLinks?: (markdown: string) => ExtractedLink[];
  // Events are published after commit; a failing subscriber must not look like a failed operation.
  onEventError?: (error: unknown) => void;
  // Undo steps kept per scope.
  historyLimit?: number;
  // Window in which `coalesce` merges steps.
  coalesceMs?: number;
};

export type Runtime<R extends Registry = Operations> = {
  readonly registry: R;
  readonly ops: OpsProxy<R>;
  execute<K extends keyof R & string>(
    id: K,
    input: InputOf<R[K]>,
    options?: ExecuteOptions,
  ): Promise<OutputOf<R[K]>>;
  // The same operations, run as another actor (for example an MCP agent session).
  as(
    actor: Actor,
    scopes?: readonly Scope[] | "*",
    options?: Omit<ExecuteOptions, "actor" | "scopes">,
  ): OpsProxy<R>;
  // Runs several operations as one database transaction and one undo step. Inside `fn`, use the
  // `ops` it receives: calling `runtime.ops` there would wait for the transaction and deadlock.
  transaction<T>(
    label: string,
    fn: (ops: OpsProxy<R>) => Promise<T>,
    options?: ExecuteOptions,
  ): Promise<T>;
  readonly history: History;
};

type Frame = {
  tx: DbTx;
  now: string;
  madeAt: string;
  groupId: string;
  actor: Actor;
  sessionId: string | null;
  scope: string;
  scopes: readonly Scope[] | "*";
  activity: boolean;
  // Activity of the operations applied so far, written when the transaction's work is done.
  drafts: ActivityDraft[];
  events: LydieEvent[];
  entries: HistoryRow[];
  afterCommit: (() => void | Promise<void>)[];
  replay: boolean;
  automations: AutomationState;
  // By the operation that is running.
  written: Written;
  guard: Guard;
  notes?: Notes;
  tidies: boolean;
  // Of the operation that is running.
  operationId: string;
};

// Automations set off during a transaction (database/automations.ts). Each top-level operation
// runs the ones its changes set off once its own work is done, then those their changes set off.
type AutomationState = {
  queue: QueuedAutomation[];
  // While an automation's or a button's actions run: whose, and how deep the chain is.
  current: AutomationRun | null;
  draining: boolean;
  // Automation and page pairs that ran in this top-level operation (each runs once per page).
  done: Set<string>;
};
type AutomationRun = { by: AutomationBy; depth: number; chain: readonly string[] };
type QueuedAutomation = {
  automation: import("@lydie/contract").Automation;
  databaseId: string;
  rowId: string;
  depth: number;
  chain: readonly string[];
};

// Handlers are checked per operation at the type level; here they are called generically.
type LooseHandler = (ctx: QueryContext | MutationContext, input: unknown) => Promise<unknown>;
type LoosePrepare = (ctx: PrepareContext, input: unknown) => Promise<unknown>;
// A prepare step's result; absent: not run yet.
type Prepared = { value: unknown } | undefined;

export function createRuntime<R extends Registry = Operations>(
  config: RuntimeConfig<R>,
): Runtime<R> {
  const registry = (config.registry ?? defaultRegistry) as R;
  const handlers = { ...coreHandlers, ...config.handlers } as Record<
    string,
    LooseHandler | undefined
  >;
  const missing = Object.keys(registry).filter((id) => !handlers[id]);
  if (missing.length > 0) throw new Error(`No handler for ${missing.join(", ")}`);
  // A prepare step belongs to the core handler: a backend that replaces the handler (the hosted
  // core's doc.restoreVersion) does its own work.
  const corePrepares = docPrepares as Record<string, LoosePrepare | undefined>;
  const coreByName = coreHandlers as Record<string, LooseHandler | undefined>;
  const prepareOf = (id: string): LoosePrepare | undefined =>
    handlers[id] === coreByName[id] ? corePrepares[id] : undefined;

  const clock = config.clock ?? { now: () => new Date() };
  const ids = config.ids ?? { uuid };
  const rawExtract: Extract =
    config.extract ??
    (config.extractLinks
      ? (markdown) => ({ ...defaultExtract(markdown), links: config.extractLinks!(markdown) })
      : defaultExtract);
  // Extraction (a full Markdown parse with the app's extractor) is a pure function of the text and
  // the slowest part of saving a large body. Operations whose input carries `markdown` extract it
  // before taking the write lock (`execute`), so the transaction, which in the browser holds the
  // one database connection, finds the result here instead of parsing while holding it.
  const extracted = new Map<string, ReturnType<Extract>>();
  const extract: Extract = (markdown) => {
    const hit = extracted.get(markdown);
    if (hit) return hit;
    return rawExtract(markdown);
  };
  const preExtract = (input: unknown) => {
    const markdown = (input as { markdown?: unknown } | null)?.markdown;
    if (typeof markdown !== "string" || markdown.length < 1024 || extracted.has(markdown)) return;
    extracted.set(markdown, rawExtract(markdown));
    // A few recent texts are enough: the entry is used by the operation that follows.
    while (extracted.size > 4) extracted.delete(extracted.keys().next().value!);
  };
  const extractLinks = (markdown: string) => extract(markdown).links;
  const onEventError = config.onEventError ?? ((error: unknown) => console.error(error));

  const base = (actor: Actor, sessionId: string | null): BaseContext => ({
    actor,
    sessionId,
    timeZone: config.timeZone?.(),
    search: config.search,
    blob: config.blob,
    exports: config.exports,
    versions: config.versions,
    ids,
    extract,
    extractLinks,
  });

  function lookup(id: string): { op: AnyOperation; handler: LooseHandler } {
    const op = registry[id];
    const handler = handlers[id];
    if (!op || !handler) throw new LydieError("unknown_operation", `Unknown operation "${id}"`);
    return { op, handler };
  }

  // Runs an operation's prepare step, if it has one, reading through `read`: its own read
  // transaction before the operation's, or the open transaction when there is no before.
  async function prepare(
    id: string,
    input: unknown,
    now: string,
    read: <T>(fn: (tx: DbRead) => Promise<T>) => Promise<T>,
  ): Promise<Prepared> {
    const run = prepareOf(id);
    if (!run) return undefined;
    return { value: await run({ versions: config.versions, now, read }, input) };
  }

  // The same before a transaction opens; the scopes are checked first, since the step may
  // already change something elsewhere (a hosted restore).
  function prepareBefore(
    op: AnyOperation,
    rawInput: unknown,
    scopes: readonly Scope[] | "*",
  ): Promise<Prepared> {
    if (!prepareOf(op.id)) return Promise.resolve(undefined);
    checkScopes(op, scopes);
    const input = parseInput(op, rawInput);
    return prepare(op.id, input, clock.now().toISOString(), (fn) => config.db.read(fn));
  }

  type ApplyOptions = {
    rewrite?: SchemaRewrite | undefined;
    undo?: boolean | undefined;
    keep?: boolean | undefined;
    prepared?: Prepared;
  };

  // Runs one mutation inside an open transaction and journals it. A top-level one (not a step of
  // a composite or of an automation) then runs the automations its changes set off.
  async function apply(
    frame: Frame,
    id: string,
    rawInput: unknown,
    applyOptions: ApplyOptions = {},
    // Run by a composite, whose own scopes were checked: a narrow scope (inbox:write) authorises
    // the steps its operation takes on the caller's behalf.
    step = false,
  ): Promise<unknown> {
    const result = await applyOne(frame, id, rawInput, applyOptions, step);
    if (!step) await drainAutomations(frame);
    return result;
  }

  async function applyOne(
    frame: Frame,
    id: string,
    rawInput: unknown,
    applyOptions: ApplyOptions,
    step: boolean,
  ): Promise<unknown> {
    const { op, handler } = lookup(id);
    if (op.kind !== "mutation") {
      throw new LydieError("invalid_input", `${id} is a query, not an operation to apply`);
    }
    if (!step) checkScopes(op, frame.scopes);
    const input = parseInput(op, rawInput);
    if (frame.replay) await checkFound(frame.tx, id, rawInput, input);
    const found =
      applyOptions.undo && !op.composite
        ? await foundBy(frame.tx, id, input, applyOptions.rewrite)
        : null;
    const operationId = ids.uuid();
    frame.operationId = operationId;
    const steps: InverseStep[] = [];
    let pinned: Record<string, unknown> = {};
    let firstWorkspace: string | null = null;
    let journaled: Record<string, unknown> | undefined;
    let remote = false;
    const prepared =
      applyOptions.prepared ?? (await prepare(id, input, frame.now, (fn) => fn(frame.tx)));
    const emitted: { event: LydieEvent; hint: ActivityHint | undefined }[] = [];
    const changes: RowChange[] = [];
    // A replayed entry says what automations did where it was made.
    const replayed = frame.replay ? automationMarkOf(rawInput) : null;
    // The device that undid it says so (`undo`), and set off no automations.
    const isUndo = Boolean(applyOptions.undo) || (frame.replay && isUndone(rawInput));
    const ctx: MutationContext = {
      ...base(frame.actor, frame.sessionId),
      tx: frame.tx,
      ...(prepared ? { prepared: prepared.value } : {}),
      ranRemotely() {
        remote = true;
      },
      now: frame.now,
      madeAt: frame.madeAt,
      undoing: isUndo,
      actorRef: actorRef(frame.actor),
      operationId,
      groupId: frame.groupId,
      emit(type, workspaceId, data, hint) {
        if (!op.emits.includes(type)) {
          throw new LydieError("internal", `${op.id} emitted undeclared event ${type}`);
        }
        firstWorkspace ??= workspaceId;
        const event = {
          id: ids.uuid(),
          type,
          workspaceId,
          at: frame.now,
          actor: frame.actor,
          operationId,
          sessionId: frame.sessionId,
          data,
        } as LydieEvent;
        frame.events.push(event);
        emitted.push({ event, hint });
      },
      pin(values) {
        pinned = { ...pinned, ...values };
      },
      async tidy(write) {
        const { tidies } = frame;
        frame.tidies = true;
        await write().finally(() => (frame.tidies = tidies));
      },
      inverse(stepOp, stepInput, stepOptions) {
        // Journaled with no steps rather than null, which would make the whole undo step impossible.
        if (applyOptions.keep) return;
        steps.push({
          op: stepOp,
          input: stepInput,
          ...(stepOptions?.rewrite ? { rewrite: stepOptions.rewrite } : {}),
        });
      },
      ...(applyOptions.rewrite ? { rewrite: applyOptions.rewrite } : {}),
      journal(value) {
        journaled = value;
      },
      exec(subId, subInput, execOptions) {
        if (!op.composite) {
          throw new LydieError("internal", `${op.id} is not composite and cannot run ${subId}`);
        }
        const undo = execOptions?.undo ?? applyOptions.undo;
        const keep = execOptions?.keep ?? applyOptions.keep;
        return apply(
          frame,
          subId,
          subInput,
          { ...execOptions, ...(undo ? { undo } : {}), ...(keep ? { keep } : {}) },
          true,
        );
      },
      may: (scope) => frame.scopes === "*" || hasScope(frame.scopes, scope),
      afterCommit(fn) {
        frame.afterCommit.push(fn);
      },
      rowChanged(change) {
        changes.push(change);
      },
      runActions(by, source, actions) {
        if (!op.composite) {
          throw new LydieError("internal", `${op.id} is not composite and cannot run actions`);
        }
        return runAutomated(frame, { by, depth: 0, chain: [] }, source, actions);
      },
    };
    const around = frame.written;
    const written: Written = new Map();
    frame.written = written;
    const result = await handler(ctx, input)
      .then((output) => parseOutput(op, output))
      .finally(() => (frame.written = around));
    // A step an automation or a button took is labelled so, in the activity log and the journal.
    const by = frame.automations.current?.by ?? replayed?.by;
    // Only this operation's own events: a composite's steps record theirs in their own `apply`.
    // Titles are read now; the rows are written together when the transaction's work is done.
    if (frame.activity) {
      const recorded = emitted.filter(({ hint }) => !hint?.quiet);
      const drafts = await activityDrafts(frame.tx, recorded);
      frame.drafts.push(
        ...(by
          ? drafts.map((d) => ({ ...d, data: { ...d.data, automation: { ...by } } }))
          : drafts),
      );
    }
    let mark: AutomationMark | null = null;
    if (changes.length > 0 && !isUndo && !replayed && frame.actor.type !== "system") {
      mark = await offerToAutomations(frame, changes);
    }
    if (by && !replayed) mark = { ...mark, by };
    if (mark) pinned = { ...pinned, [AUTOMATION_KEY]: mark };
    if (op.composite) return result;
    if (found !== null) pinned = { ...pinned, [UNDO_KEY]: { found } };
    else if (applyOptions.undo && applyOptions.rewrite) pinned = { ...pinned, [UNDO_KEY]: {} };

    const recorded = { ...(input as Record<string, unknown>), ...pinned };
    parseInput(op, recorded);
    const workspaceId = firstWorkspace ?? workspaceOf(recorded, result);
    if (!remote) {
      await frame.tx.oplog.append({
        id: operationId,
        operation: op.id,
        input: recorded,
        actor: frame.actor,
        sessionId: frame.sessionId,
        workspaceId,
        createdAt: frame.now,
        version: LYDIE_VERSION,
      });
    }
    const inverse =
      op.undo === "inverse"
        ? await withLeft(frame.tx, op.id, steps.reverse(), actorRef(frame.actor), written)
        : null;
    for (const undoing of inverse ?? []) madeIn.set(undoing, operationId);
    const entry: HistoryRow = {
      id: operationId,
      operation: op.id,
      // The journal is kept and listed (history.listBySession), never replayed: no secrets.
      input: redactInput(op, journaled ?? recorded) as Record<string, unknown>,
      inverse,
      touches: touchesOf(op.id, recorded, inverse),
      actor: frame.actor,
      sessionId: frame.sessionId,
      groupId: frame.groupId,
      scope: frame.scope,
      workspaceId,
      createdAt: frame.now,
      undoneAt: null,
    };
    await frame.tx.history?.append(entry);
    frame.entries.push(entry);
    return result;
  }

  // The changes an operation reported, offered to their collections' automations: those they set
  // off are queued. Returns what to pin into the operation's logged input (null: no collection
  // involved has automations).
  async function offerToAutomations(
    frame: Frame,
    changes: readonly RowChange[],
  ): Promise<AutomationMark | null> {
    const store = frame.tx.databases;
    if (!store) return null;
    const run = frame.automations.current;
    const depth = run?.depth ?? 0;
    const chain = run?.chain ?? [];
    const now = new Date(frame.now);
    const when = { me: personBehind(frame.actor), now: now.getTime(), today: automationToday(now) };
    let offered = false;
    const stopped: { id: string; name: string }[] = [];
    for (const databaseId of new Set(changes.map((c) => c.databaseId))) {
      const database = await store.get(databaseId);
      if (!database || database.deletedAt) continue;
      const automations = enabledAutomations(database.config);
      if (automations.length === 0) continue;
      offered = true;
      const properties = await store.properties(databaseId);
      for (const change of changes) {
        if (change.databaseId !== databaseId) continue;
        // A template is not one of the collection's pages.
        if (templatesOf(database.config).includes(change.rowId)) continue;
        for (const automation of automations) {
          if (!triggers(automation, change, properties, when)) continue;
          // An automation never sets itself off again within one chain.
          if (chain.includes(automation.id)) continue;
          if (depth >= MAX_AUTOMATION_DEPTH) {
            if (!stopped.some((s) => s.id === automation.id)) {
              stopped.push({ id: automation.id, name: automation.name });
            }
            continue;
          }
          frame.automations.queue.push({
            automation,
            databaseId,
            rowId: change.rowId,
            depth,
            chain,
          });
        }
      }
    }
    if (!offered) return null;
    return { ran: true, ...(stopped.length > 0 ? { stopped } : {}) };
  }

  // Runs actions as steps of the frame's current operation, labelled with whose they are.
  async function runAutomated(
    frame: Frame,
    run: AutomationRun,
    source: ActionSource,
    actions: readonly import("@lydie/contract").AutomationAction[],
  ) {
    const previous = frame.automations.current;
    frame.automations.current = run;
    try {
      return await runActions(actions, source, {
        tx: frame.tx,
        now: frame.now,
        me: personBehind(frame.actor),
        exec: (id, input) => apply(frame, id, input, {}, true),
      });
    } finally {
      frame.automations.current = previous;
    }
  }

  // Runs the automations a top-level operation set off, and those their changes set off, in order.
  async function drainAutomations(frame: Frame): Promise<void> {
    const state = frame.automations;
    if (state.draining || state.queue.length === 0) return;
    state.draining = true;
    try {
      for (let item = state.queue.shift(); item; item = state.queue.shift()) {
        const { automation, databaseId, rowId } = item;
        const key = `${automation.id}:${rowId}`;
        if (state.done.has(key)) continue;
        state.done.add(key);
        const row = await frame.tx.docs.get(rowId);
        if (!row || row.deletedAt || row.parentId !== databaseId) continue;
        const properties = (await frame.tx.databases?.properties(databaseId)) ?? [];
        try {
          await runAutomated(
            frame,
            {
              by: { kind: "automation", id: automation.id, name: automation.name },
              depth: item.depth + 1,
              chain: [...item.chain, automation.id],
            },
            { properties, row },
            automation.actions,
          );
        } catch (error) {
          if (!(error instanceof LydieError)) throw error;
          throw new LydieError(error.code, `Automation "${automation.name}": ${error.message}`, {
            ...(error.hint ? { hint: error.hint } : {}),
            ...(error.details !== undefined ? { details: error.details } : {}),
          });
        }
      }
    } finally {
      state.queue.length = 0;
      state.done.clear();
      state.draining = false;
    }
  }

  const tidied: Tidied = new Map();
  const theirs: Theirs = new Set();
  const authors = createAuthors();

  function newFrame(tx: DbTx, options: ExecuteOptions | undefined): Frame {
    const actor = options?.actor ?? config.actor;
    const now = clock.now().toISOString();
    const frame: Frame = {
      tx,
      now,
      madeAt: earlier(options?.madeAt, now),
      groupId: ids.uuid(),
      actor,
      sessionId: options?.sessionId ?? null,
      scope: options?.scope ?? "default",
      scopes: options?.scopes ?? config.scopes ?? "*",
      activity: options?.activity ?? true,
      drafts: [],
      events: [],
      entries: [],
      afterCommit: [],
      replay: options?.replay ?? false,
      automations: { queue: [], current: null, draining: false, done: new Set() },
      written: new Map(),
      guard: createGuard(
        tidied,
        theirs,
        !options?.tidies && actorRef(actor) === actorRef(config.actor),
        (...place) => frame.notes?.holds(...place),
      ),
      tidies: options?.tidies ?? false,
      operationId: "",
    };
    frame.tx = frameTx(tx, frame, authors);
    guardIn.set(frame.tx, frame.guard);
    authorsIn.set(frame.tx, authors.covered);
    return frame;
  }

  // Opens a transaction, runs `body` in it, then publishes events and runs after-commit work.
  async function inTransaction<T>(
    options: ExecuteOptions | undefined,
    body: (frame: Frame) => Promise<T>,
  ): Promise<{ result: T; frame: Frame }> {
    let frame: Frame | undefined;
    const result = await config.db.write(async (tx) => {
      const f = newFrame(tx, options);
      frame = f;
      const value = await body(f);
      if (options?.step && f.entries.some(takesAway))
        throw new LydieError(
          "invalid_input",
          "A step that makes or restores something cannot be undone by name",
        );
      await writeActivity(f.tx, f.drafts, () => ids.uuid());
      return value;
    });
    const done = frame!;
    done.guard.committed();
    if (done.events.length > 0 && config.events) {
      try {
        await config.events.publish(done.events);
      } catch (error) {
        onEventError(error);
      }
    }
    for (const fn of done.afterCommit) {
      try {
        await fn();
      } catch (error) {
        onEventError(error);
      }
    }
    return { result, frame: done };
  }

  function stepOf(frame: Frame, label: string, options?: ExecuteOptions): HistoryStep | null {
    if (frame.entries.length === 0) return null;
    // One change that cannot be undone makes the whole step not undoable.
    if (frame.entries.some((e) => e.inverse === null)) return null;
    const inverse = [...frame.entries].reverse().flatMap((e) => e.inverse ?? []);
    if (inverse.length === 0) return null;
    return {
      id: frame.groupId,
      label,
      scope: frame.scope,
      inverse,
      entryIds: frame.entries.map((e) => e.id),
      at: Date.parse(frame.now),
      ...(options?.coalesce ? { coalesce: options.coalesce } : {}),
      ...(options?.step ? { name: options.step } : {}),
    };
  }

  const history = createHistory({
    limit: config.historyLimit ?? 200,
    coalesceMs: config.coalesceMs ?? 1500,
    async run(step, scope, later, redoes) {
      // Inverses with a prepare step (a hosted restore) do it before the transaction, in order.
      const prepared: Prepared[] = [];
      for (const s of step.inverse) {
        const { op } = lookup(s.op);
        prepared.push(await prepareBefore(op, s.input, config.scopes ?? "*"));
      }
      let guard: Guard | undefined;
      const undoing = inTransaction({ scope }, async (f) => {
        ({ guard } = f);
        f.guard.begin(step.inverse);
        for (const [i, s] of step.inverse.entries()) {
          f.guard.expect(s);
          await checkTaken(f.tx, step.inverse, s, actorRef(f.actor), later, undefined, redoes);
          await apply(f, s.op, s.input, { rewrite: s.rewrite, undo: true, prepared: prepared[i] });
        }
        f.guard.begin([]);
        await f.tx.history?.markUndone(step.entryIds, f.now);
      });
      const { frame } = await undoing.catch((error) => {
        guard?.refused();
        throw error;
      });
      return stepOf(frame, step.label);
    },
  });

  async function execute(id: string, rawInput: unknown, options?: ExecuteOptions) {
    const { op, handler } = lookup(id);
    const scopes = options?.scopes ?? config.scopes ?? "*";
    if (op.kind === "query") {
      checkScopes(op, scopes);
      const input = parseInput(op, rawInput);
      const actor = options?.actor ?? config.actor;
      const progress = options?.onProgress ? { progress: options.onProgress } : {};
      const prepared = await prepareBefore(op, input, scopes);
      const before = prepared ? { prepared: prepared.value } : {};
      return config.db.read(async (tx) =>
        parseOutput(
          op,
          await handler(
            {
              ...base(actor, options?.sessionId ?? null),
              tx,
              now: clock.now().toISOString(),
              may: (scope: Scope) => scopes === "*" || hasScope(scopes, scope),
              ...progress,
              ...before,
            },
            input,
          ),
        ),
      );
    }
    preExtract(rawInput);
    const prepared = await prepareBefore(op, rawInput, scopes);
    const { result, frame } = await inTransaction(options, (f) =>
      apply(f, id, rawInput, { prepared }),
    );
    if (options?.history !== false) {
      const step = stepOf(frame, options?.label ?? op.summary, options);
      if (step) history.record(step);
    }
    return result;
  }

  async function transaction<T>(
    label: string,
    fn: (ops: OpsProxy<R>) => Promise<T>,
    options?: ExecuteOptions,
  ): Promise<T> {
    const { result, frame } = await inTransaction(options, (f) =>
      fn(
        buildProxy(registry, async (id, input) => {
          const { op, handler } = lookup(id);
          // Its first step is with the version history, which may be in the database this holds.
          if (prepareOf(id))
            throw new LydieError("invalid_input", `${id} cannot run inside a transaction`, {
              hint: "Run it on its own, before or after.",
            });
          if (op.kind === "mutation") return apply(f, id, input);
          checkScopes(op, f.scopes);
          const parsed = parseInput(op, input);
          const prepared = await prepare(id, parsed, f.now, (fn) => fn(f.tx));
          const before = prepared ? { prepared: prepared.value } : {};
          return parseOutput(
            op,
            await handler(
              { ...base(f.actor, f.sessionId), tx: f.tx, now: f.now, ...before },
              parsed,
            ),
          );
        }),
      ),
    );
    if (options?.history !== false) {
      const step = stepOf(frame, label, options);
      if (step) history.record(step);
    }
    return result;
  }

  const proxy = (options?: ExecuteOptions) =>
    buildProxy(registry, (id, input) => execute(id, input, options));
  return {
    registry,
    ops: proxy(),
    execute: execute as Runtime<R>["execute"],
    as: (actor, scopes, options) =>
      proxy({
        scope: `actor:${actorRef(actor)}`,
        ...options,
        actor,
        ...(scopes ? { scopes } : {}),
      }),
    transaction,
    history,
  };
}

// The transaction as one frame's handlers see it (a new object per transaction, which per-
// transaction caches key on). A savepoint that rolls back drops the activity its operations
// queued, and writes that can change a database's schema forget the cached relation keys.
function frameTx(tx: DbTx, frame: Frame, authors: ReturnType<typeof createAuthors>): DbTx {
  const wrapped: DbTx = { ...tx };
  const forget = () => forgetRelationKeys(wrapped);
  if (tx.savepoint) {
    wrapped.savepoint = async <T>(fn: () => Promise<T>): Promise<T> => {
      const queued = frame.drafts.length;
      try {
        return await tx.savepoint!(fn);
      } catch (error) {
        frame.drafts.length = queued;
        notes.forget();
        forget();
        throw error;
      }
    };
  }
  const { docs } = tx;
  wrapped.docs = {
    ...docs,
    purge: (ids) => (forget(), docs.purge(ids)),
    update(id, patch) {
      const { updatedBy: _, updatedAt: __, ...rest } = patch;
      return docs.update(id, frame.tidies ? rest : patch);
    },
  };
  const store = tx.databases;
  if (store) {
    wrapped.databases = {
      ...store,
      insert: (database) => (forget(), store.insert(database)),
      update: (id, patch) => (forget(), store.update(id, patch)),
      insertProperty: (property) => (forget(), store.insertProperty(property)),
      updateProperty: (id, patch) => (forget(), store.updateProperty(id, patch)),
    };
  }
  const notes = noteWrites(
    wrapped,
    (table, id, field, was, now) => {
      frame.guard.wrote(table, id, field, was);
      if (isWhole(table, field)) return;
      if (frame.tidies) frame.guard.tidied(table, id, field, was, now, frame.operationId);
      noted(frame.written, table, id, field, now);
    },
    (row, was, { updatedBy }) => {
      if (!frame.tidies) authors.signed(row, was, updatedBy, frame.operationId);
    },
  );
  frame.notes = notes;
  return wrapped;
}

function buildProxy<R extends Registry>(
  registry: R,
  execute: (id: string, input: unknown) => Promise<unknown>,
): OpsProxy<R> {
  const root: Record<string, Record<string, (input: unknown) => Promise<unknown>>> = {};
  for (const id of Object.keys(registry)) {
    const dot = id.indexOf(".");
    const ns = (root[id.slice(0, dot)] ??= {});
    ns[id.slice(dot + 1)] = (input) => execute(id, input);
  }
  return root as OpsProxy<R>;
}

function checkScopes(op: AnyOperation, granted: readonly Scope[] | "*"): void {
  if (granted === "*") return;
  const missing = op.scopes.filter((scope) => !hasScope(granted, scope));
  if (missing.length > 0) {
    throw new LydieError("forbidden", `${op.id} requires ${missing.join(", ")}`, {
      hint: "Ask for a token with the missing scopes.",
    });
  }
}

function parseInput(op: AnyOperation, input: unknown): unknown {
  const result = op.input.safeParse(input);
  if (!result.success) {
    throw new LydieError("invalid_input", z.prettifyError(result.error), {
      details: result.error.issues,
    });
  }
  return result.data;
}

function parseOutput(op: AnyOperation, output: unknown): unknown {
  const result = op.output.safeParse(output);
  if (!result.success) {
    throw new LydieError("internal", `${op.id} returned invalid output`, {
      details: result.error.issues,
    });
  }
  return result.data;
}

// A device's clock may be ahead.
function earlier(madeAt: string | undefined, now: string): string {
  const at = madeAt === undefined ? Number.NaN : Date.parse(madeAt);
  return at < Date.parse(now) ? new Date(at).toISOString() : now;
}

// The day an automation runs, on the device that runs it.
function automationToday(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function workspaceOf(input: Record<string, unknown>, output: unknown): string | null {
  if (typeof input.workspaceId === "string") return input.workspaceId;
  const doc = (output as { document?: { workspaceId?: unknown } } | null)?.document ?? output;
  const workspaceId = (doc as { workspaceId?: unknown } | null)?.workspaceId;
  return typeof workspaceId === "string" ? workspaceId : null;
}
