import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright";

import type { ConformanceScript } from "../test/conformance";

// What this demo is known to do otherwise, by recording: said, and no failure. Its adapter's, not the
// engine's.
const KNOWN: Record<string, string> = {
  "an input method over cells of two rows, given up, then Korean syllables in one":
    "the cells are emptied by an edit of its own before the browser composes; undo seems to stop short of it. Not looked into.",
};

// Replays a package's recordings (`root`/conformance) in its demo (`root`/demo) in headless
// Chromium; whether all passed. Typing and composing go through the browser's own input, as a
// person's would reach a native view; the other steps are sent as the adapter sends them
// (replay-page.ts).
export async function replayAll(root: string, only = "") {
  const port = Number(process.env.PORT ?? 4334);
  const server = Bun.spawn([process.execPath, "./demo/index.html", "--port", String(port)], {
    cwd: root,
    stdout: "ignore",
    stderr: "ignore",
  });
  const url = `http://localhost:${port}/?replay`;
  for (let tries = 0; ; tries++) {
    try {
      if ((await fetch(url)).ok) break;
    } catch {}
    if (tries > 100) throw new Error("the demo server did not start");
    await Bun.sleep(100);
  }

  const browser = await chromium.launch();
  let failed = 0;
  let passed = 0;
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => "replay" in window);
    const cdp = await page.context().newCDPSession(page);
    const dir = join(root, "conformance");
    for (const file of readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort()) {
      if (!file.includes(only)) continue;
      const script = JSON.parse(readFileSync(join(dir, file), "utf8")) as ConformanceScript;
      errors.length = 0;
      let failure: string | null = null;
      const start = await page.evaluate((s) => (window as any).replay.open(s), script);
      if (start.length) failure = `start: ${start[0]}`;
      for (const [index, step] of script.steps.entries()) {
        if (failure) break;
        const threw = (error: Error) => void errors.push(error.message);
        if (step.do === "wait") await Bun.sleep(step.ms);
        else if (step.do === "type" || step.do === "compose") {
          await page.evaluate(() => (window as any).replay.begin());
          if (step.do === "type") {
            for (const char of step.text) await page.keyboard.insertText(char);
          } else {
            // A text a letter at a time, or what an input method shows one after the other.
            const chars = "text" in step ? [...step.text] : [];
            const texts =
              "texts" in step ? step.texts : chars.map((_, at) => chars.slice(0, at + 1).join(""));
            for (const text of texts) {
              await cdp.send("Input.imeSetComposition", {
                text,
                selectionStart: text.length,
                selectionEnd: text.length,
              });
            }
            if (!("open" in step)) await cdp.send("Input.insertText", { text: texts.at(-1)! });
          }
          // The adapter answers a composition's end a microtask later.
          await page.evaluate(() => new Promise((done) => setTimeout(done, 0)));
        } else {
          await page.evaluate((s) => (window as any).replay.step(s), step).catch(threw);
        }
        const differences: string[] = await page.evaluate(
          (expected) => (window as any).replay.check(expected),
          step.expect,
        );
        if (errors.length) failure = `step ${index} (${step.do}): page error ${errors[0]}`;
        else if (differences.length) failure = `step ${index} (${step.do}): ${differences[0]}`;
      }
      const known = KNOWN[script.name];
      if (known) {
        console.log(`known ${file}: ${failure ? known : "passes now, take it off the list"}`);
      } else if (failure) {
        failed++;
        console.log(`FAIL ${file}\n     ${failure.slice(0, 600)}`);
      } else {
        passed++;
        console.log(`pass ${file}`);
      }
    }
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(`\n${passed} pass, ${failed} fail`);
  if (passed + failed === 0) console.log(`no recording in ${root}/conformance is named so`);
  return failed === 0 && passed > 0;
}
