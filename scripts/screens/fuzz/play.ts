// Plays steps on a screen the way a shell has it, as JSON text over `serveScreen`, and holds it to rules after
// each. Steps are given, or thought of as it goes; the same steps play the same way again.
import { applyPatches, serveScreen } from "@lydie/contract/screens";
import type { CoreMessage, Patch, Script, Step } from "@lydie/contract/screens";
import type { z } from "zod";

import { contracts } from "../contracts.ts";
import { openHarness } from "../harness.ts";
import type { Watch } from "../harness.ts";
import { listedTwice, saidOften } from "../recordings.ts";
import { offers, SECRETS } from "./offers.ts";
import type { Offer, Shell } from "./offers.ts";
import { settled } from "./settled.ts";

export type World = Omit<Script, "steps">;
// "rest": everything held is let go, and what shows has to be what is stored. "close": the screen goes
// with what is on its way.
export type Ending = "rest" | "close";
export type Broken = { step: number; rule: string; detail: string };
export type Played = {
  steps: Step[];
  broken: Broken | null;
  // Questions to the store, by step.
  asked: number[];
  taken: Set<string>;
};
export type Situation = {
  state: unknown;
  offered: Offer[];
  // Actions that were offered before and are not now, and some that never were.
  refused: { type: string }[];
  gate: Step | null;
  watch: Watch;
};

type Effect = { type: string } & Record<string, unknown>;
type Broke = { rule: string; detail: string };

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);
const copy = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const NOBODY = "00000000-0000-7000-8000-00000000dead";
// An id, a day, a section's key: what names a thing. Texts and choices of a fixed kind are not.
const NAMES_A_THING =
  /^(page|property|view|entry|section|parent|card|from|to|column|item|thread|comment|workspace|choice|group|ask|template|step)$/;

// What a screen is empty or gone without; the others only add to it.
const READS: Record<string, string> = {
  collection: "definition",
  collectionViews: "definition",
  viewOptions: "definition",
  moveCard: "definition",
  // What was found stands while nothing can be read.
  search: "none",
  workspaces: "none",
  signIn: "none",
  deleteAccount: "none",
  captures: "none",
};

const short = (value: unknown) => JSON.stringify(value).slice(0, 700);

// Says that something did not work: a toast, or what State has for it.
const TROUBLE = new Set(["error", "retry", "message", "notice", "note"]);
function trouble(state: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === "string" && TROUBLE.has(key)) found.push(value);
    else if (typeof value === "object" && value !== null)
      for (const [name, each] of Object.entries(value)) walk(each, TROUBLE.has(key) ? key : name);
  };
  walk(state, "");
  return found;
}
const BUSY = new Set(["busy", "pending", "saving", "signingOut", "moving", "loading"]);
function unfinished(state: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value !== "object" || value === null) return;
    for (const [key, each] of Object.entries(value)) {
      const at = `${path}.${key}`;
      if (BUSY.has(key) && each) found.push(at);
      if (key === "phase" && each === "loading") found.push(at);
      walk(each, at);
    }
  };
  walk(state, "");
  return found;
}

export async function play(
  world: World,
  next: (now: Situation, step: number) => Promise<Step | null> | Step | null,
  ending: Ending = "rest",
): Promise<Played> {
  const contract = contracts.find(({ name }) => name === world.screen)!;
  const parse = (action: unknown) =>
    (contract.action as z.ZodType).parse(action) as { type: string };
  const crashes: string[] = [];
  const onCrash = (error: unknown) =>
    crashes.push(error instanceof Error ? error.message : String(error));
  process.on("unhandledRejection", onCrash);
  const harness = await openHarness(world);
  const { screen, watch } = harness;
  const before = watch.held();
  const played: Played = { steps: [], broken: null, asked: [], taken: new Set() };

  let replica: unknown = null;
  let rev = 0;
  let messages: CoreMessage[] = [];
  const problems: Broke[] = [];
  const host = serveScreen(contract as never, screen as never, (text) => {
    const message = JSON.parse(text) as CoreMessage;
    messages.push(message);
    if (message.type === "state" || message.type === "patch") {
      if (message.rev !== ++rev)
        problems.push({ rule: "patches", detail: `rev ${message.rev} after ${rev - 1}` });
    }
    if (message.type === "state") replica = message.state;
    if (message.type === "patch")
      try {
        replica = applyPatches(replica, message.patches as Patch[]);
      } catch (error) {
        problems.push({ rule: "patches", detail: (error as Error).message });
      }
    // Of each as it is posted: a shell draws those on the way too.
    if (message.type === "state" || message.type === "patch")
      for (const detail of listedTwice(replica)) problems.push({ rule: "lists once", detail });
    if (message.type === "refused") problems.push({ rule: "throws", detail: message.message });
  });

  const shell: Shell = {
    asks: new Set(),
    undo: new Set(),
    steps: new Set(),
    // And one that has gone, which nobody can know while nothing can be read.
    pages: [
      NOBODY,
      ...world.seed.flatMap(({ operation, input }) =>
        ["doc.create", "database.create", "database.createRow"].includes(operation)
          ? [(input as { id: string }).id]
          : [],
      ),
    ],
  };
  const seen = new Map<string, { type: string }>();
  let gate: Step | null = world.before?.at(-1) ?? null;

  const effectsOf = (from: readonly CoreMessage[]) =>
    from.flatMap((message) => (message.type === "effect" ? [message.effect as Effect] : []));
  const listen = (effects: readonly Effect[]) => {
    for (const effect of effects) {
      if (effect.type === "confirm") shell.asks.add(String(effect.ask));
      if (effect.type === "toast" && effect.undo)
        shell.steps.add((effect.undo as { step: string }).step);
      if (effect.type === "deleted" || effect.type === "trashed")
        shell.undo.add(String(effect.comment ?? "page"));
    }
  };
  const rules = (): Broke[] => {
    const state = copy(screen.state);
    const found = [...problems.splice(0)];
    if (!same(replica, state))
      found.push({
        rule: "patches",
        detail: `the shell has ${short(replica)}, the driver ${short(state)}`,
      });
    const read = contract.state.safeParse(state);
    if (!read.success) found.push({ rule: "schema", detail: read.error.message.slice(0, 400) });
    else if (!same(copy(read.data), state))
      found.push({ rule: "schema", detail: "State says more than its schema" });
    for (const effect of effectsOf(messages)) {
      const said = contract.effect.safeParse(effect);
      if (!said.success)
        found.push({
          rule: "schema",
          detail: `${short(effect)} ${said.error.message.slice(0, 200)}`,
        });
    }
    for (const often of saidOften(state)) found.push({ rule: "ids", detail: often });
    const out = JSON.stringify(messages);
    for (const [name, secret] of Object.entries(SECRETS))
      if (out.includes(secret)) found.push({ rule: "secrets", detail: `the ${name} came out` });
    for (const crash of crashes.splice(0)) found.push({ rule: "crash", detail: crash });
    return found;
  };
  const settle = async (): Promise<Broke[]> => {
    try {
      await harness.quiet();
      return [];
    } catch (error) {
      return [{ rule: "restless", detail: (error as Error).message }];
    }
  };
  const offeredIn = (state: unknown): Offer[] =>
    offers[world.screen]!(state as never, shell).map((offer) => ({
      ...offer,
      action: parse(offer.action) as Offer["action"],
    }));

  const finish = async (broken: Broken | null): Promise<Played> => {
    host.close();
    await harness.close();
    process.off("unhandledRejection", onCrash);
    return { ...played, broken };
  };
  const first = (found: readonly Broke[], step: number): Broken | null =>
    found.length > 0 ? { step, ...found[0]! } : null;

  const opened = first([...(await settle()), ...rules()], -1);
  if (opened) return finish(opened);
  listen(effectsOf(messages));

  for (let i = 0; ; i++) {
    const was = copy(screen.state);
    const offered = offeredIn(was);
    const keys = new Set(offered.map(({ action }) => JSON.stringify(action)));
    // What a view shows can be set from any sheet over it, whatever is drawn.
    const refused = [...seen].flatMap(([key, action]) =>
      keys.has(key) || /^set(Filter|Sorts|Grouping|Columns)$/.test(action.type) ? [] : [action],
    );
    for (const { action } of offered.slice(0, 40)) {
      if (/^(type|write|search)/.test(action.type)) continue;
      const name = Object.keys(action).find(
        (key) => NAMES_A_THING.test(key) && action[key] !== null,
      );
      if (!name) continue;
      const other = parse({ ...action, [name]: NOBODY });
      if (!keys.has(JSON.stringify(other))) refused.push(other);
    }
    for (const { action } of offered) seen.set(JSON.stringify(action), action);

    const step = await next({ state: was, offered, refused, gate, watch }, i);
    if (!step) break;
    messages = [];
    const { attempts, asked } = watch;
    const refusals = watch.refusals.length;
    let isOffered: Offer | undefined;
    if (step.do === "dispatch") {
      const action = parse(step.action);
      isOffered = offered.find((offer) => same(offer.action, action));
      if (isOffered) played.taken.add(action.type);
      if (action.type === "answer") shell.asks.delete(String((action as { ask?: string }).ask));
      host.receive(JSON.stringify({ type: "dispatch", action }));
    } else {
      if (step.do === "hold" || step.do === "fail") gate = step;
      if (step.do === "release") gate = null;
      try {
        await harness.act(step);
      } catch {
        // Refused by the store: nothing happened, and it is not a step.
        i--;
        continue;
      }
    }
    played.steps.push(step);
    const found = [...(await settle()), ...rules()];
    played.asked.push(watch.asked - asked);
    const state = copy(screen.state);
    const effects = effectsOf(messages);
    listen(effects);

    const nothing = same(state, was) && effects.length === 0 && watch.attempts === attempts;
    if (step.do === "dispatch" && !isOffered && !nothing)
      found.push({
        rule: "refuses",
        detail: `did ${short(effects)}, ${watch.attempts - attempts} writes${same(state, was) ? "" : ", another State"}`,
      });
    // While the store is held a tap can wait for it.
    if (isOffered && !isOffered.may && nothing && gate === null)
      found.push({ rule: "accepts", detail: "nothing came of it" });

    const refusedNow = watch.refusals.slice(refusals);
    if (refusedNow.length > 0) {
      const toasts = effects.filter(
        (effect) => effect.type === "toast" && effect.style === "error",
      );
      const said = trouble(state).filter(
        (text) => !trouble(was).includes(text) || refusedNow.some((each) => text.includes(each)),
      );
      const { retry } = state as { retry?: string | null };
      if (toasts.length === 0 && said.length === 0 && !retry)
        found.push({ rule: "says failures", detail: `${refusedNow[0]} was not said` });
    }
    if (gate?.do === "fail" && gate.what === (READS[world.screen] ?? "pages")) {
      const { phase } = state as { phase?: string };
      const claims =
        (phase === "empty" || phase === "gone") && phase !== (was as { phase?: string }).phase;
      if (claims)
        found.push({ rule: "says failures", detail: `“${phase}”, while nothing could be read` });
    }
    const broken = first(found, played.steps.length - 1);
    if (broken) return finish(broken);
  }

  const last = played.steps.length;
  if (ending === "close") {
    host.close();
    messages = [];
    await harness.act({ do: "release" });
    for (let i = 0; i < 3; i++) {
      await harness.act({ do: "wait", ms: 60_000 });
      await settle();
    }
    watch.leaveTree();
    const found: Broke[] = [];
    if (messages.length > 0)
      found.push({ rule: "closes", detail: `said ${short(messages[0])} afterwards` });
    const held = watch.held();
    if (held > 0)
      found.push({ rule: "closes", detail: `${held} subscriptions or timers are left` });
    for (const crash of crashes.splice(0)) found.push({ rule: "crash", detail: crash });
    return finish(first(found, last));
  }

  messages = [];
  await harness.act({ do: "release" });
  await settle();
  for (let i = 0; i < 3; i++) {
    await harness.act({ do: "wait", ms: 60_000 });
    await settle();
  }
  const found = rules();
  const state = copy(screen.state);
  const isComing = watch.context().awaitingFirstSync === true;
  for (const at of isComing ? [] : unfinished(state))
    found.push({ rule: "comes to rest", detail: `${at} is still set` });
  const fresh = await watch.again();
  const off = fresh.subscribe(() => void fresh.state);
  await settle();
  const difference = settled(world.screen, state, copy(fresh.state));
  if (difference) found.push({ rule: "shows what is stored", detail: difference });
  off();
  fresh.close();
  host.close();
  watch.leaveTree();
  const held = watch.held();
  if (held > 0)
    found.push({
      rule: "closes",
      detail: `${held} subscriptions or timers are left (${before} before)`,
    });
  return finish(first(found, last));
}
