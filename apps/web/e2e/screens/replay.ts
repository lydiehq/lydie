// Plays a recording of a contract on the web app: each step a person takes is done with the pointer, the others
// in the recording's world, and after each the page is held against the recorded State, as
// apps/ios/UITests/Player.swift does. A screen has a `Reading` of its own beside this file.
import { applyPatches } from "@lydie/contract/screens";
import type { Recording } from "@lydie/contract/screens";
import type { Browser, Locator, Page } from "playwright";

import { NOW } from "../../../../scripts/screens/harness.ts";
import { watchErrors } from "../helpers.ts";
import { openWorld } from "./world.ts";
import type { Bridge, PageWorld } from "./world.ts";

const PATIENCE_MS = 5000;

type Question = { message: string; detail: string | null; confirm: string };
type Said = { message: string; detail: string | null };

export type Reading<State, Action, Effect> = {
  // Goes to where the screen is drawn.
  arrive(hand: Hand, start: State, recording: Recording): Promise<void>;
  // What the web has to have in its world besides the recording's: a text to comment on.
  prepare?(harness: PageWorld["harness"], recording: Recording): Promise<void>;
  // The queries and operations the screen reads with.
  reads: readonly string[];
  // "absent": the web has no way to do it.
  perform(
    action: Action,
    at: { state: State; after: State; effects: readonly Effect[] },
    hand: Hand,
  ): Promise<void | "absent">;
  // Another day, other rights: what the page has to be told or done for it.
  context?(set: Record<string, unknown>, hand: Hand): Promise<void>;
  // That an Effect reached the window.
  performed(effect: Effect, hand: Hand): Promise<void>;
  // What the page shows otherwise than State says.
  differences(state: State, hand: Hand, seen: Seen): Promise<void>;
};

export class Seen {
  wrong: string[] = [];
  compared = 0;
  want(ok: boolean, what: string) {
    this.compared++;
    if (!ok) this.wrong.push(what);
  }
  same(what: string, have: unknown, want: unknown) {
    const [a, b] = [JSON.stringify(have), JSON.stringify(want)];
    this.want(a === b, `${what}: want ${b} have ${a}`);
  }
}

export class Hand {
  at = "start";
  wrong: string[] = [];
  compared = 0;
  toasts = 0;
  // What the open question's button says; null without one. It stays while other things happen.
  confirm: string | null = null;
  // What the screen was drawn in is gone, as a dialog that is done.
  isGone = false;
  constructor(
    readonly page: Page,
    readonly world: PageWorld,
  ) {}

  note(what: string) {
    this.wrong.push(`${this.at}: ${what}`);
  }
  async open(path: string) {
    await this.page.evaluate((to) => (window as unknown as Bridge).lydieOpen(to), path);
  }
  async overlay(id: string, props?: unknown) {
    await this.page.evaluate(
      ([which, how]) => (window as unknown as Bridge).lydieOverlay(which, how),
      [id, props] as const,
    );
  }
  // Another screen has the page, which goes there once; then back to this one, as it was left.
  // `back`: its path, where the page has a tab of its own.
  async wentTo(page: string | null, back?: string) {
    this.compared++;
    const shown = this.page.getByTestId("page");
    await shown.waitFor({ timeout: PATIENCE_MS });
    if (page !== null && (await shown.innerText()) !== `/d/${page}`)
      this.note(`it went to ${await shown.innerText()}`);
    if (back) await this.open(back);
    else await this.page.evaluate(() => (window as unknown as Bridge).lydieRun("core.back"));
  }
  // `off`: State says it cannot be pressed, so that is what is looked at.
  async press(button: Locator, off = false) {
    this.compared++;
    if (off) {
      if (!(await button.isDisabled())) this.note(`${button} can be pressed`);
    } else await button.click({ timeout: PATIENCE_MS });
  }

  get question() {
    return this.page.getByRole("alertdialog");
  }
  async showsQuestion({ message, detail, confirm }: Question) {
    this.confirm = confirm;
    this.compared++;
    await this.question.waitFor({ timeout: PATIENCE_MS });
    const text = await this.question.innerText();
    for (const part of [message, detail])
      if (part !== null && !text.includes(part)) this.note(`the question says ${text}`);
    if ((await this.question.getByRole("button", { name: confirm, exact: true }).count()) !== 1)
      this.note(`the question has no ${confirm}`);
  }
  async answer(yes: boolean) {
    const name = yes ? (this.confirm ?? "") : "Cancel";
    this.confirm = null;
    await this.question.getByRole("button", { name, exact: true }).click({ timeout: PATIENCE_MS });
    await this.question.waitFor({ state: "detached", timeout: PATIENCE_MS });
  }
  async showsToast({ message, detail }: Said) {
    this.compared++;
    this.toasts++;
    const toast = this.page.getByLabel("Notifications").getByText(message, { exact: true }).last();
    await toast.waitFor({ timeout: PATIENCE_MS });
    if (detail !== null)
      await this.page
        .getByLabel("Notifications")
        .getByText(detail, { exact: true })
        .last()
        .waitFor();
  }
}

export async function play<State, Action, Effect extends { type: string }>(
  browser: Browser,
  url: string,
  recording: Recording,
  reading: Reading<State, Action, Effect>,
  // How long the page may take to be as State says.
  patienceMs = PATIENCE_MS,
): Promise<{ wrong: string[]; compared: number; steps: number }> {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    locale: "en-US",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  const errors = watchErrors(page);
  // Its days are counted from the recording's own.
  await page.clock.setFixedTime(NOW);
  const prepare = async (harness: PageWorld["harness"]) => reading.prepare?.(harness, recording);
  const world = await openWorld(page, recording, reading.reads, prepare);
  const { harness } = world;
  const hand = new Hand(page, world);

  // It comes over several frames and from another process: until it is as State says.
  async function look(state: State) {
    const until = Date.now() + patienceMs;
    for (;;) {
      await harness.quiet();
      const seen = new Seen();
      const isAsked = (await hand.question.count()) > 0;
      // A question has the accessibility tree to itself.
      if (!isAsked && !hand.isGone) await reading.differences(state, hand, seen);
      if (seen.wrong.length === 0 || Date.now() > until) {
        hand.compared += seen.compared;
        for (const each of seen.wrong) hand.note(each);
        return;
      }
      await Bun.sleep(25);
    }
  }

  try {
    await page.goto(url);
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    const states = [recording.start.state as State];
    for (const { expect } of recording.steps)
      states.push(applyPatches(states.at(-1), expect.patches) as State);
    await reading.arrive(hand, states[0]!, recording);
    await look(states[0]!);
    for (const [index, step] of recording.steps.entries()) {
      const action = step.do === "dispatch" ? (step.action as Action & { type: string }) : null;
      hand.at = `step ${index + 1} ${action?.type ?? step.do}`;
      const [state, after] = [states[index]!, states[index + 1]!];
      const effects = step.expect.effects as Effect[];
      if (step.do === "dispatch") {
        world.going();
        const how = await reading.perform(step.action as Action, { state, after, effects }, hand);
        if (how === "absent") {
          if (step.expect.patches.length + effects.length > 0) world.skipAnswer();
          console.log(`REPLAY   ${recording.screen}-${recording.name} ${hand.at}: not on the web`);
          continue;
        }
      } else {
        await harness.act(step);
        if (step.do === "release") world.released();
        if (step.do === "wait") world.passed();
        if (step.do === "context") {
          await world.tellAccount();
          await reading.context?.(step.set, hand);
        }
      }
      for (const effect of effects) await reading.performed(effect, hand);
      if ((await hand.question.count()) !== (hand.confirm === null ? 0 : 1))
        hand.note("whether something is asked");
      if ((await page.getByLabel("Notifications").getByRole("alert").count()) > hand.toasts)
        hand.note("something is said that is not recorded");
      // A phone looks again when it is asked to; the web has followed the change by then.
      const next = recording.steps[index + 1];
      const looksNext =
        step.do === "change" &&
        next?.do === "dispatch" &&
        (next.action as { type: string }).type === "refresh";
      await look(looksNext ? states[index + 2]! : after);
    }
    // What the recording makes fail may be logged.
    const failures = [...(recording.before ?? []), ...recording.steps].flatMap((step) =>
      step.do === "fail" ? [step.message] : [],
    );
    for (const error of errors)
      if (!failures.some((message) => error.includes(message))) hand.note(error);
  } catch (error) {
    hand.note(error instanceof Error ? error.message : String(error));
  } finally {
    await context.close();
    await world.close();
  }
  return { wrong: hand.wrong, compared: hand.compared, steps: recording.steps.length };
}
