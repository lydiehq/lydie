// The conformance recordings through prosemirror-view in a browser, against a Plume Session:
// keys, typing and composing are the browser's own input. BROWSER=webkit|firefox runs another
// engine (default chromium). Only Chromium has an input method a driver can use; elsewhere its
// events are made around the browser's edits.
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { chromium, firefox, webkit } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";

import { sessionDriver } from "../test/drive";
import { recorded } from "../test/read-recordings";
import { stepsOf } from "../test/recordings";
import type { Recorded, RunsOf } from "../test/recordings";
import type { Outcome, Step } from "../test/web";
import type { ReplayPage } from "./replay-page";

declare const replay: ReplayPage;

export type Difference = { reason: string; steps: Record<string, number[]>; browser?: string };

// The steps of a recording that are known to differ in a browser.
export const stepsKnown =
  (differences: readonly Difference[]) =>
  (name: string, browser: string): ReadonlySet<number> =>
    new Set(
      differences
        .filter((each) => !each.browser || each.browser === browser)
        .flatMap(({ steps }) => steps[name] ?? []),
    );

const ENGINES = { chromium, firefox, webkit };
const engine = (process.env.BROWSER ?? "chromium") as keyof typeof ENGINES;

// The parts of two outcomes that are not the same, short enough to read.
function apart(expected: object, got: object): string {
  const [a, b] = [expected, got] as Record<string, unknown>[];
  return Object.keys(a!)
    .filter((part) => !Bun.deepEquals(a![part], b![part]))
    .map((part) => {
      const [want, have] = [JSON.stringify(a![part]), JSON.stringify(b![part])];
      let from = 0;
      while (want[from] === have[from]) from++;
      const cut = (text: string) => text.slice(Math.max(0, from - 60), from + 140);
      return `  ${part}\n    engine …${cut(want)}\n    web    …${cut(have)}`;
    })
    .join("\n");
}

// `root`: the package whose e2e/index.html installs the same runs (`installReplay`).
export function replayInBrowser(options: {
  root: string;
  dir: string;
  // What is changed in them for this editor (null: not for it).
  adapt?: (script: Recorded) => Recorded | null;
  runsOf: RunsOf;
  // The schema the tests of input methods are on.
  blankSchema: string;
  // Also whole blocks selected and HTML pasted (`stepsOf`).
  more?: boolean;
  // Differences that are known, by the test and its step: the replay goes on from what the engine
  // has. One that is not there fails, and so does one that is no longer a difference.
  known?: (test: string, browser: string) => ReadonlySet<number>;
  // What the editor has in the engine's words, where it has its own for the same.
  same?: (outcome: Outcome, engine: Outcome) => Outcome;
}) {
  const { root, dir, runsOf, blankSchema, more, known, same = (outcome) => outcome } = options;
  const { adapt = (script) => script } = options;
  const scripts = recorded(dir).flatMap((script) => adapt(script) ?? []);
  let server: Bun.Subprocess;
  let browser: Browser;
  let page: Page;
  let cdp: CDPSession | null = null;

  beforeAll(async () => {
    await GlobalRegistrator.unregister();
    server = Bun.spawn([process.execPath, "./e2e/index.html", "--port", "0"], {
      cwd: root,
      stdout: "pipe",
      stderr: "inherit",
    });
    let said = "";
    for await (const chunk of server.stdout as ReadableStream<Uint8Array>) {
      said += new TextDecoder().decode(chunk);
      if (/http:\/\/\S+/.test(said)) break;
    }
    browser = await ENGINES[engine].launch();
    page = await browser.newPage();
    await page.goto(/http:\/\/[\w.:-]+/.exec(said)![0]);
    await page.waitForFunction(() => "replay" in window);
    if (engine === "chromium") cdp = await page.context().newCDPSession(page);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
  });

  // What an input method shows that has not committed it yet.
  let composing: string | null = null;

  // `texts`: what the input method shows, one after the other; the last is what it commits, unless
  // the composition stays open.
  async function compose(texts: string[], open = false) {
    if (cdp) {
      // As a keyboard has it: the key an input method takes comes before its composition.
      const key = { key: "Process", windowsVirtualKeyCode: 229 };
      if (composing === null)
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      for (const text of texts) {
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      }
      composing = open ? texts.at(-1)! : null;
      if (open) return;
      await cdp.send("Input.insertText", { text: texts.at(-1)! });
    } else {
      await page.evaluate((list) => replay.compose(list), texts);
    }
    await page.waitForFunction(() => replay.settled());
    // prosemirror-view reads the page once more after a composition; a person is slower than that.
    if (cdp) await page.waitForTimeout(60);
  }

  // A word replaced by the keyboard, wherever the caret is: the input method is given its place.
  async function replaceWord({
    replace: places,
    text,
    caret,
  }: Extract<Step, { replace: unknown }>) {
    const [from, to] = await page.evaluate((given) => replay.textOffsets(given), places);
    await cdp!.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      replacementStart: from!,
      replacementEnd: to!,
    });
    await cdp!.send("Input.insertText", { text });
    await page.waitForFunction(() => replay.settled());
    const [block, offset] = places[0]!;
    if (caret[0] !== block || caret[1] !== offset + text.length)
      await page.evaluate((select) => replay.run({ select }), caret);
  }

  async function run(step: Step) {
    // A tap or a key elsewhere commits what the input method shows; a change from elsewhere does not.
    if (composing !== null && !("composed" in step || "remote" in step || "wait" in step))
      await compose([composing]);
    if ("type" in step) {
      for (const char of step.type) await page.keyboard.type(char);
    } else if ("compose" in step) {
      const chars = [...step.compose];
      await compose(chars.map((_, index) => chars.slice(0, index + 1).join("")));
    } else if ("wait" in step) {
      // The page's clock goes on between steps.
    } else if ("composed" in step) {
      await compose(step.composed, step.open);
    } else if ("replace" in step) {
      await replaceWord(step);
    } else if ("key" in step) {
      const parts = step.key.split(/-(?!$)/);
      const names: Record<string, string> = { Mod: "Meta", Ctrl: "Control" };
      for (let time = 0; time < (step.times ?? 1); time++)
        await page.keyboard.press(parts.map((part) => names[part] ?? part).join("+"));
    } else {
      await page.evaluate((value) => replay.run(value), step);
    }
  }

  // The browser tells the editor of a caret it moved a moment later.
  async function outcomeLike(engineHas: Outcome) {
    const expected = JSON.stringify(engineHas);
    await page
      .waitForFunction((wanted) => replay.outcome() === wanted, expected, {
        timeout: known ? 400 : 1500,
      })
      .catch(() => {});
    return same(JSON.parse(await page.evaluate(() => replay.outcome())) as Outcome, engineHas);
  }

  for (const script of scripts) {
    const steps = stepsOf(script, more, engine === "chromium");
    // One that differs may leave the page: WebKit goes back on a Backspace nothing takes.
    if (!steps || script.differs) continue;
    for (const [index, { name, schema, preset }] of runsOf(script).entries()) {
      const title = `${name}${script.preset.tables ? ", grid" : ""}: ${script.name}`;
      test(title, async () => {
        composing = null;
        const session = sessionDriver(schema, schema.nodeFromJSON(script.doc), preset);
        await page.evaluate(([s, i]) => replay.open(s, i), [script, index] as const);
        const start = Date.UTC(2026, 0, 1);
        const expectedHere = known?.(script.name, engine);
        const met: number[] = [];
        const unknown: string[] = [];
        try {
          for (const [at, step] of steps.entries()) {
            setSystemTime(start + at * 1000);
            await session.run(step);
            const outcome = session.outcome();
            setSystemTime();
            await page.evaluate(() => replay.tick());
            await run(step);
            // An arrow the editor leaves moves the caret in a browser; a Session's view does that.
            if ("key" in step && step.key.includes("Arrow")) {
              // Its own move is told a frame later: before it, it would undo this one.
              await page.evaluate(
                () => new Promise((done) => requestAnimationFrame(() => setTimeout(done))),
              );
              if (!(await page.evaluate(() => replay.handled())))
                await page.evaluate((json) => replay.select(json), outcome.selection);
            }
            const expected = JSON.parse(JSON.stringify(outcome)) as object;
            const got = (await outcomeLike(outcome)) as object;
            if (!expectedHere) {
              expect({ step: at, ...got }).toEqual({ step: at, ...expected });
              continue;
            }
            if (Bun.deepEquals(got, expected)) continue;
            if (expectedHere.has(at)) met.push(at);
            else unknown.push(`step ${at} ${JSON.stringify(step)}\n${apart(expected, got)}`);
            await page.evaluate((value) => replay.adopt(value), outcome);
          }
          if (!expectedHere) return;
          if (unknown.length) throw new Error(`Not in the ledger:\n${unknown.join("\n")}`);
          expect(met, "steps the ledger has that differ").toEqual([...expectedHere]);
        } finally {
          setSystemTime();
          session.destroy();
        }
      });
    }
  }

  const blank = scripts.find((script) => script.schema === blankSchema)!;
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

  async function openPage(...content: object[]) {
    const script = { ...blank, preset: {}, doc: { type: "doc", content } };
    await page.evaluate((value) => replay.open(value, 0), script);
  }

  const held = async () =>
    JSON.parse(await page.evaluate(() => replay.outcome())) as { doc: { content: object[] } };

  test("an input method that converts what it shows commits the last text only", async () => {
    await openPage(paragraph("a b"));
    await page.evaluate(() => replay.run({ select: [0, 2] }));
    await compose(["に", "にほ", "にほん", "日本"]);
    expect((await held()).doc.content).toEqual([paragraph("a 日本b")]);
    await page.keyboard.type("c");
    expect((await held()).doc.content).toEqual([paragraph("a 日本cb")]);
  });

  test("a composition over a selection replaces it, in one undo step", async () => {
    await openPage(paragraph("one two"));
    await page.evaluate(() => replay.run({ select: [0, 4], to: [0, 7] }));
    await compose(["k", "か", "課"]);
    expect((await held()).doc.content).toEqual([paragraph("one 課")]);
    await page.keyboard.press("Meta+z");
    expect((await held()).doc.content).toEqual([paragraph("one two")]);
  });
}
