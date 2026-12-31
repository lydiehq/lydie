import { isUuid, linkKey } from "@lydie/contract";

import type { Host, OpenHost } from "../host.ts";
import { load } from "../host.ts";
import { createPlayer } from "../play.ts";
import type { Core, Player } from "../play.ts";
import { firstDifference } from "../recording.ts";
import type { Action, Row, Seed, State } from "../recording.ts";
import { ActionSource } from "./generate.ts";
import { Random } from "./random.ts";

export type Mode = "local" | "hosted";
export type Side = { open: OpenHost; core?: Core };

// `step`: the last action that ran.
export type Failure = {
  kind: "stores" | "broken" | "undo" | "redo" | "taken" | "uploaded";
  step: number;
  operation: string;
  what: string;
};
export type Case = { mode: Mode; seed: Seed | null; actions: Action[] };

export async function start(
  side: Side,
  { mode, seed }: Pick<Case, "mode" | "seed">,
): Promise<Player> {
  const host: Host = await side.open(mode);
  if (seed) await load(host, seed.state);
  return createPlayer(host, side.core);
}

// Where actions come from: a generator that looks at the workspace, or a list.
export type Source = (world: Required<State>, step: number) => Action | undefined;

const listed =
  (actions: readonly Action[]): Source =>
  (_, step) =>
    actions[step];

export type Run = { actions: Action[]; failure: Failure | null };

// The same actions on two stores: every answer, refusal, event and changed row must agree.
export async function runBoth(
  a: Side,
  b: Side,
  setting: Pick<Case, "mode" | "seed">,
  source: Source,
  isKnown: (failure: Failure) => boolean = () => false,
): Promise<Run> {
  const [one, other] = [await start(a, setting), await start(b, setting)];
  const actions: Action[] = [];
  let world = await one.state();
  for (let step = 0; ; step++) {
    const action = source(world, step);
    if (!action) return { actions, failure: null };
    actions.push(action);
    const [want, got] = [await one.step(action), await other.step(action)];
    const what = firstDifference(want, got);
    if (what)
      return { actions, failure: { kind: "stores", step, operation: nameOf(action), what } };
    // Not a refusal: the core failed, on both of them.
    if (want.error?.code === "internal" || want.error?.code === "thrown") {
      const { code, message = "" } = want.error;
      const failure: Failure = {
        kind: "broken",
        step,
        operation: nameOf(action),
        what: `${code}: ${message}`,
      };
      if (!isKnown(failure)) return { actions, failure };
    }
    world = await one.state();
  }
}

export const nameOf = (action: Action) => (action.do === "execute" ? action.operation : action.do);

const isChange = (action: Action) => action.do === "execute" || action.do === "transaction";

// Every change undone and done again right away: undoing brings back what people saw before it,
// and doing it again what they saw after.
export async function runUndone(
  side: Side,
  setting: Pick<Case, "mode" | "seed">,
  source: Source,
  isKnown: (failure: Failure) => boolean = () => false,
): Promise<Run> {
  const player = await start(side, setting);
  const actions: Action[] = [];
  let world = await player.state();
  let before = world;
  for (let step = 0; ; step++) {
    const action = source(world, step);
    if (!action) return { actions, failure: null };
    actions.push(action);
    if (!isChange(action)) {
      if (action.do === "wait") await player.step(action);
      continue;
    }
    player.runtime.history.clear();
    await player.step(action);
    const stack = "as" in action ? action.as?.stack : undefined;
    world = await player.state();
    const stray = strayRelationLinks(world);
    if (stray)
      return {
        actions,
        failure: {
          kind: "broken",
          step,
          operation: nameOf(action),
          what: `relation links: ${stray}`,
        },
      };
    const after = world;
    const healing = lookedUpAgain(before, after);
    const undone = withCaptureOptions(action, before, after);
    if (!player.runtime.history.canUndo(stack)) {
      before = after;
      continue;
    }
    for (const kind of ["undo", "redo"] as const) {
      const { error } = await player.step({ do: kind, ...(stack ? { stack } : {}) });
      const now = visible(await player.state(), healing);
      const what = error
        ? `${kind} refused: ${error.message ?? error.code}`
        : firstDifference(visible(kind === "undo" ? undone : after, healing), now);
      if (!what) continue;
      const failure = { kind, step, operation: nameOf(action), what };
      if (!isKnown(failure)) return { actions, failure };
      break;
    }
    world = await player.state();
    before = world;
  }
}

// A relation's value and its links say the same: one that differs, in words.
function strayRelationLinks(state: Required<State>): string | null {
  const pages = new Map(state.documents.map((d) => [d.id, d]));
  const databases = new Set(state.databases.filter((d) => !d.deletedAt).map((d) => d.id));
  const relations = new Map<unknown, string[]>();
  for (const p of state.properties)
    if (p.type === "relation" && !p.deletedAt && databases.has(p.databaseId))
      relations.set(p.databaseId, [...(relations.get(p.databaseId) ?? []), p.key as string]);
  const want = new Set<string>();
  for (const row of state.documents)
    for (const key of relations.get(row.parentId) ?? [])
      for (const id of [(row.properties as Row)[key]].flat())
        if (isUuid(id)) want.add([row.id, key, id, pages.has(id) ? id : null].join(" "));
  const got = new Set(
    state.links
      .filter((link) => link.sourceProperty && isUuid(link.targetRef))
      .map((l) => [l.sourceId, l.sourceProperty, l.targetRef, l.targetId ?? null].join(" ")),
  );
  const missing = [...want].find((link) => !got.has(link));
  const extra = [...got].find((link) => !want.has(link));
  return missing ? `lacks ${missing}` : extra ? `has ${extra}` : null;
}

// The option a capture's type needed stays when the capture is undone: others may use it by then.
function withCaptureOptions(
  action: Action,
  before: Required<State>,
  after: Required<State>,
): Required<State> {
  const steps =
    action.do === "execute" ? [action] : action.do === "transaction" ? action.operations : [];
  const types: unknown[] = steps.flatMap(({ operation, input }) =>
    operation === "inbox.capture" ? ((input as Row).type ?? []) : [],
  );
  if (types.length === 0) return before;
  const optionsOf = (row: Row | undefined) =>
    ((row?.config as Row | undefined)?.options ?? []) as Row[];
  const properties = before.properties.map((row) => {
    if (row.key !== "Type" || row.type !== "select") return row;
    const old = optionsOf(row);
    const added = optionsOf(after.properties.find((p) => p.id === row.id)).filter(
      (option) => types.includes(option.name) && !old.some((o) => o.name === option.name),
    );
    if (added.length === 0) return row;
    return { ...row, config: { ...(row.config as Row), options: [...old, ...added] } };
  });
  return { ...before, properties };
}

const linkOf = (link: Row) => [link.sourceId, link.sourceProperty, link.targetRef].join(" ");

// Links any save of their page looks up again, whatever else it changes, and undoing it leaves
// where they lead now: those to a page in the trash or to none, where a live one has that title,
// and relative ones, which follow the folder.
function lookedUpAgain(state: Required<State>, after: Required<State>): Set<string> {
  const live = state.documents.filter((d) => !d.deletedAt);
  const ids = new Set(live.map((d) => d.id));
  const titles = new Set(
    [...live, ...after.documents.filter((d) => !d.deletedAt)].map((d) => linkKey(String(d.title))),
  );
  return new Set(
    state.links
      .filter(
        ({ targetId, targetKey, targetRef }) =>
          (!ids.has(targetId) && titles.has(targetKey as string)) ||
          /^\.\.?\//.test(String(targetRef)),
      )
      .map(linkOf),
  );
}

// What people see. Undoing a creation puts it in the trash, so what is there counts as gone; the
// times and authors of rows and the ids of links are new each time.
export function visible(state: Required<State>, healing: ReadonlySet<string> = new Set()) {
  const live = new Set(state.documents.filter((d) => !d.deletedAt).map((d) => d.id));
  const pick = (row: Row, fields: string[]) =>
    Object.fromEntries(fields.filter((f) => row[f] !== undefined).map((f) => [f, row[f]]));
  const kept = (rows: Row[]) => rows.filter((row) => !row.deletedAt);
  const keyed = (rows: Row[], fields: string[]) =>
    Object.fromEntries(rows.map((row) => [row.id as string, pick(row, fields)]));
  const databases = new Set(
    kept(state.databases)
      .filter((d) => live.has(d.id))
      .map((d) => d.id),
  );
  const ordered = (rows: Row[], within = "databaseId") => {
    const out: Record<string, string[]> = {};
    const sorted = [...rows].sort((a, b) =>
      `${String(a.sortKey)} ${String(a.id)}` < `${String(b.sortKey)} ${String(b.id)}` ? -1 : 1,
    );
    for (const row of sorted)
      (out[String(row[within] ?? row.workspaceId)] ??= []).push(row.id as string);
    return out;
  };
  const parts = (rows: Row[]) => kept(rows).filter((row) => databases.has(row.databaseId));
  const properties = parts(state.properties);
  const views = parts(state.views);
  const links: Record<string, string[]> = {};
  for (const row of state.links) {
    const { id: _, sourceId, targetId, ...link } = row;
    if (!live.has(sourceId) || healing.has(linkOf(row))) continue;
    const target = live.has(targetId) ? targetId : null;
    const rest = Object.entries(link).sort(([a], [b]) => (a < b ? -1 : 1));
    (links[sourceId as string] ??= []).push(JSON.stringify([target, rest]));
  }
  for (const list of Object.values(links)) list.sort();
  return {
    documents: keyed(kept(state.documents), ["parentId", "title", "properties"]),
    // Their keys are seen by nobody: siblings that shared one stay apart once something is put between them.
    pageOrder: ordered(kept(state.documents), "parentId"),
    bodies: keyed(
      state.bodies.filter((b) => live.has(b.id) && b.markdown !== ""),
      ["markdown"],
    ),
    links,
    blocks: state.blocks.filter((b) => live.has(b.docId)),
    attachments: keyed(kept(state.attachments), ["documentId", "filename"]),
    threads: keyed(kept(state.threads), ["parentId", "body", "anchor", "kind"]),
    resolved: kept(state.threads)
      .filter((t) => t.resolvedAt)
      .map((t) => t.id),
    favorites: keyed(state.favorites, ["documentId"]),
    databases: keyed(
      state.databases.filter((d) => databases.has(d.id)),
      ["config"],
    ),
    properties: keyed(properties, ["name", "type", "key", "config"]),
    propertyOrder: ordered(properties),
    views: keyed(views, ["name", "type", "config"]),
    viewOrder: ordered(views),
    workspaces: keyed(state.workspaces, ["name", "slug"]),
  };
}

export type Check = (setting: Pick<Case, "mode" | "seed">, source: Source) => Promise<Run>;

export function randomCase(
  check: Check,
  setting: Pick<Case, "mode" | "seed">,
  seed: number,
  length: number,
  // One person's changes, or two people's by turns.
  people: 1 | 2 = 1,
): Promise<Run> {
  const actions = new ActionSource(new Random(seed));
  return check(setting, (world, step) => {
    if (step >= length) return undefined;
    return people === 1 ? actions.next(world) : actions.nextOfTwo(world);
  });
}

export const playCase = (check: Check, { actions, ...setting }: Case): Promise<Run> =>
  check(setting, listed(actions));

// What a failure is about, whatever ids and texts it happened with.
export function signature({ kind, what, operation }: Failure): string {
  const path = what.includes(" refused: ") ? "refused" : what.split(":")[0]!;
  const lost = kind !== "stores" && what.includes(": want null, got nothing") ? " null" : "";
  const words = path.replace(/\[\d+\]/g, "[]").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "id");
  return `${kind} ${operation} ${words}${lost}`;
}

// Fewer and simpler actions that still fail in the same way.
export async function shrink(check: Check, failing: Case, failure: Failure, limit = 400) {
  const wanted = signature(failure);
  let best = { ...failing, actions: failing.actions.slice(0, failure.step + 1) };
  let found = failure;
  let tries = 0;
  const end = performance.now() + 60_000;
  const attempt = async (actions: Action[]): Promise<boolean> => {
    if (tries++ >= limit || performance.now() > end) return false;
    const { failure: now } = await playCase(check, { ...best, actions });
    if (!now || signature(now) !== wanted) return false;
    best = { ...best, actions: actions.slice(0, now.step + 1) };
    found = now;
    return true;
  };
  for (
    let size = Math.ceil(best.actions.length / 2);
    size >= 1;
    size = size > 1 ? Math.ceil(size / 2) : 0
  )
    for (let at = best.actions.length - size; at >= 0; at -= size)
      await attempt(best.actions.filter((_, i) => i < at || i >= at + size));
  for (let i = best.actions.length - 1; i >= 0; i--) {
    for (;;) {
      const smaller = simpler(best.actions[i]!);
      let done = true;
      for (const action of smaller) {
        if (await attempt(best.actions.map((a, j) => (j === i ? action : a)))) {
          done = false;
          break;
        }
      }
      if (done || tries >= limit || performance.now() > end) break;
    }
  }
  return { case: best, failure: found };
}

function* simpler(action: Action): Generator<Action> {
  if (action.do === "transaction") {
    for (const call of action.operations) yield { do: "execute", ...call };
    return;
  }
  if (action.do !== "execute") return;
  const { as, ...plain } = action;
  if (as) yield plain;
  for (const input of without(action.input)) yield { ...action, input };
}

// The value with one field or item left out, at any depth.
function* without(value: unknown): Generator<unknown> {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield value.filter((_, j) => j !== i);
    for (let i = 0; i < value.length; i++)
      for (const item of without(value[i])) yield value.map((v, j) => (j === i ? item : v));
  } else if (value && typeof value === "object") {
    const entries = Object.entries(value);
    for (const [name] of entries) yield Object.fromEntries(entries.filter(([n]) => n !== name));
    for (const [name, item] of entries)
      for (const smaller of without(item)) yield { ...value, [name]: smaller };
  }
}
