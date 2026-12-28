// Plays a recording of a contract on the web app: each step a person takes is done with the pointer, the others
// in the recording's world, and after each the page is held against the recorded State, as
// apps/ios/UITests/Player.swift does. A screen has a `Reading` of its own beside this file.
import { readFileSync } from "node:fs";

import { applyPatches } from "@lydie/contract/screens";
import type { Recording } from "@lydie/contract/screens";
import type { Browser, Locator, Page } from "playwright";

import { RECORDINGS } from "../../../../scripts/screens/recordings.ts";
import { watchErrors } from "../helpers.ts";
import { openWorld } from "./world.ts";
import type { Bridge } from "./world.ts";

const PATIENCE_MS = 5000;

type Question = { message: string; detail: string | null; confirm: string };
type Said = { message: string; detail: string | null };

export type Reading<State, Action, Effect> = {
  path: string;
  // The queries and operations the screen reads with.
  reads: readonly string[];
  perform(
    action: Action,
    at: { state: State; after: State; effects: readonly Effect[] },
    hand: Hand,
  ): Promise<void>;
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
  constructor(readonly page: Page) {}

  note(what: string) {
    this.wrong.push(`${this.at}: ${what}`);
  }
  async open(path: string) {
    await this.page.evaluate((to) => (window as unknown as Bridge).lydieOpen(to), path);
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
    const toast = this.page.getByLabel("Notifications").getByText(message, { exact: true });
    await toast.waitFor({ timeout: PATIENCE_MS });
    if (detail !== null)
      await this.page.getByLabel("Notifications").getByText(detail, { exact: true }).waitFor();
  }
}

export async function play<State, Action, Effect extends { type: string }>(
  browser: Browser,
  url: string,
  name: string,
  reading: Reading<State, Action, Effect>,
): Promise<{ wrong: string[]; compared: number; steps: number }> {
  const recording = JSON.parse(readFileSync(`${RECORDINGS}/${name}.json`, "utf8")) as Recording;
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    locale: "en-US",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  const errors = watchErrors(page);
  const hand = new Hand(page);
  const { harness, released, close } = await openWorld(page, recording, reading.reads);

  // It comes over several frames and from another process: until it is as State says.
  async function look(state: State) {
    const until = Date.now() + PATIENCE_MS;
    for (;;) {
      await harness.quiet();
      const seen = new Seen();
      const isAsked = (await hand.question.count()) > 0;
      // A question has the accessibility tree to itself.
      if (!isAsked) await reading.differences(state, hand, seen);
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
    await hand.open(reading.path);
    const states = [recording.start.state as State];
    for (const { expect } of recording.steps)
      states.push(applyPatches(states.at(-1), expect.patches) as State);
    await look(states[0]!);
    for (const [index, step] of recording.steps.entries()) {
      const action = step.do === "dispatch" ? (step.action as Action & { type: string }) : null;
      hand.at = `step ${index + 1} ${action?.type ?? step.do}`;
      const [state, after] = [states[index]!, states[index + 1]!];
      const effects = step.expect.effects as Effect[];
      if (step.do === "dispatch")
        await reading.perform(step.action as Action, { state, after, effects }, hand);
      else {
        await harness.act(step);
        if (step.do === "release") released();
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
    for (const error of errors) hand.note(error);
  } catch (error) {
    hand.note(error instanceof Error ? error.message : String(error));
  } finally {
    await context.close();
    await close();
  }
  return { wrong: hand.wrong, compared: hand.compared, steps: recording.steps.length };
}
