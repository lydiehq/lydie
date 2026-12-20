// Dev builds only: an end-to-end check of the native editor inside the app, started from Home
// when the bundle is built with EXPO_PUBLIC_PLUME_PROBE=1 (and EXPO_PUBLIC_PLUME=1). Home loads
// this file behind that check, so other bundles do not contain it. It makes a page, types into
// the native view the way the keyboard does, and follows the edit through the save, the store
// and the live query back to the view. The result goes to Documents/plume-probe.json.
import { queries } from "@lydie/store";
import { File, Paths } from "expo-file-system";
import type { useRouter } from "expo-router";

import type { Core } from "@/core/core";
import { createPage, saveBody } from "@/core/pages";

import type { EditorFormatState } from "./index";
import type { ProbeHooks, ProbeView } from "./plume-probe-hooks";

const START = [
  "Intro paragraph.",
  "",
  "- [ ] a task",
  "- [x] done",
  "",
  "> [!note] Heads up",
  "> Inside the callout.",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "See [[Roadmap]].",
  "",
  "Last line",
  "",
].join("\n");

// Written by hand from the edits below: the paragraph grows, a bulleted item with bold text
// follows it, the first task is ticked (the changed list is written again), and the last line
// joins the one before.
const EDITED = [
  "Intro paragraph. More",
  "",
  "- item **bold**",
  "",
  // A task list right after a bulleted list with the same marker would join it.
  "* [x] a task",
  "* [x] done",
  "",
  "> [!note] Heads up",
  "> Inside the callout.",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "See [[Roadmap]].Last line",
  "",
].join("\n");

type Router = ReturnType<typeof useRouter>;

export async function runProbe(core: Core, router: Router): Promise<void> {
  const steps: { name: string; ok: boolean; detail: string }[] = [];
  const check = (name: string, ok: boolean, detail: unknown = "") =>
    steps.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  let view: ProbeView | null = null;
  let docId = "";
  const formats: EditorFormatState[] = [];
  const reported: string[] = [];
  const flushes: string[] = [];
  (globalThis as { __plumeProbe?: ProbeHooks }).__plumeProbe = {
    attach: (id, attached) => {
      if (id === docId) view = attached;
    },
    format: (state) => void formats.push(state),
    flushed: (event) => void flushes.push(event),
    document: (id, json) => {
      if (id === docId) reported.push(json.slice(0, 120));
    },
  };
  const body = async () => {
    const [row] = await core.store.query(queries.getDoc(docId));
    return row?.body?.markdown ?? null;
  };
  const started = Date.now();
  let again: Awaited<ReturnType<ProbeView["probe"]>>;
  try {
    const { id, created } = createPage(core);
    docId = id;
    await created;
    await saveBody(core, id, START);
    router.push({ pathname: "/d/[id]", params: { id } });
    await until(() => view !== null, 10_000, "the native view did not attach");
    const native = () => view!;

    const before = await native().probe([{ op: "focus" }]);
    check(
      "the page opens in the native view",
      before.texts[0] === "Intro paragraph.",
      before.texts,
    );

    await native().probe([
      { op: "caret", text: "Intro paragraph.", at: "end" },
      { op: "press", text: " More" },
      { op: "press", text: "\n" },
      { op: "press", text: "- item " },
    ]);
    // The toolbar's own path, as a tap on Bold takes it.
    native().handle.command("bold");
    await pause(100);
    await native().probe([{ op: "press", text: "bold" }]);
    native().handle.command("bold");
    await pause(100);
    const edited = await native().probe([
      { op: "toggle", text: "a task" },
      { op: "caret", text: "Last line", at: "start" },
      { op: "backspace" },
    ]);
    check(
      "the edits went in without a step failing and the view agrees with the engine",
      edited.failures.length === 0 && edited.mismatch === null,
      { failures: edited.failures, mismatch: edited.mismatch, texts: edited.texts },
    );
    check(
      "onState reached the toolbar's state, with bold on while it was",
      formats.some((state) => state.focused && state.marks.includes("bold")) &&
        formats.some((state) => state.block === "bulletList"),
      formats.slice(-3),
    );

    await native().handle.flush();
    const saved = await waitFor(body, (markdown) => markdown === EDITED, 5_000);
    check("the save reaches the store as the Markdown written by hand", saved === EDITED, saved);

    await pause(1_500);
    const after = await native().probe([]);
    check(
      "the save coming back through the live query does not reload the view",
      after.loads === edited.loads && same(after.keys, edited.keys),
      { loads: [edited.loads, after.loads], keysKept: same(after.keys, edited.keys) },
    );

    const elsewhere = EDITED.replace("Intro paragraph. More", "Intro changed elsewhere");
    await saveBody(core, id, elsewhere);
    const shown = await waitFor(
      () => native().probe([]),
      (state) => state.texts[0] === "Intro changed elsewhere",
      5_000,
    );
    check(
      "a body changed elsewhere while the page is open reaches the view",
      shown.texts[0] === "Intro changed elsewhere" && shown.loads === after.loads + 1,
      { first: shown.texts[0], loads: shown.loads },
    );

    const typed = await native().probe([
      { op: "focus" },
      { op: "caret", text: "Intro changed elsewhere", at: "end" },
      { op: "press", text: " and typed" },
    ]);
    const reportedBefore = reported.length;
    const flushesBefore = flushes.length;
    router.back();
    const left = await waitFor(
      body,
      (markdown) => markdown?.startsWith("Intro changed elsewhere and typed\n") ?? false,
      5_000,
    );
    const leftReports = reported.slice(reportedBefore);
    const leftFlushes = flushes.slice(flushesBefore);

    // Longer than the screen, so the keyboard covers text; left open for screenshots.
    const lines = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join("\n\n");
    await saveBody(core, id, `${(await body()) ?? ""}\n${lines}\n`);
    view = null;
    await pause(800);
    router.push({ pathname: "/d/[id]", params: { id } });
    await until(() => view !== null, 10_000, "the native view did not attach again");
    await native().probe([{ op: "focus" }]);
    await pause(800);
    const low = await native().probe([{ op: "caret", text: "Line 40", at: "end" }, { op: "show" }]);
    await pause(500);
    const low2 = await native().probe([]);
    check(
      "the caret stays above the keyboard",
      low2.keyboardTop !== null &&
        low2.caretBottom !== null &&
        low2.caretBottom <= low2.keyboardTop,
      { caretBottom: low2.caretBottom, keyboardTop: low2.keyboardTop, before: low.caretBottom },
    );
    // Ends scrolled into the page, the title gone under the bar.
    again = await native().probe([{ op: "caret", text: "Line 20", at: "end" }, { op: "show" }]);
    check(
      "leaving the page saves what was typed last",
      left?.startsWith("Intro changed elsewhere and typed\n") ?? false,
      {
        saved: left?.split("\n")[0],
        shown: typed.texts[0],
        reports: leftReports,
        flushes: leftFlushes,
        native: [typed.reports, again.reports],
      },
    );
  } catch (error) {
    check(
      "the probe ran to the end",
      false,
      error instanceof Error ? error.message : String(error),
    );
  }
  const result = {
    passed: steps.length > 0 && steps.every((step) => step.ok),
    steps,
    docId,
    ms: Date.now() - started,
  };
  new File(Paths.document, "plume-probe.json").write(JSON.stringify(result, null, 2));
  console.log("plume probe", result.passed ? "passed" : "failed");
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, ms: number, message: string) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(message);
    await pause(50);
  }
}

// The last value read, as soon as it passes or when time is up.
async function waitFor<T>(read: () => Promise<T>, passes: (value: T) => boolean, ms: number) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!passes(value) && Date.now() < deadline) {
    await pause(100);
    value = await read();
  }
  return value;
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);
