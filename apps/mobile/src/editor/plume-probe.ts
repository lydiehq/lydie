// Dev builds only: an end-to-end check of the native editor inside the app, started from Home
// when the bundle is built with EXPO_PUBLIC_PLUME_PROBE=1 (and EXPO_PUBLIC_PLUME=1). Home loads
// this file behind that check, so other bundles do not contain it. It makes a page, types into
// the native view the way the keyboard does, and follows the edit through the save, the store
// and the live query back to the view. The result goes to Documents/plume-probe.json.
import { parse, save, schema } from "@lydie/markdown";
import { queries } from "@lydie/store";
import { File, Paths } from "expo-file-system";
import type { useRouter } from "expo-router";

import type { Core } from "@/core/core";
import { createPage, renamePage, saveBody } from "@/core/pages";
import { cloud } from "@/core/session-native";

import type { EditorFormatState } from "./index";
import type { ProbeHooks, ProbeRow, ProbeView } from "./plume-probe-hooks";
import { undrawnNode } from "./plume-session";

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
  "Visit [the site](https://lydie.co).",
  "",
  "See [[No page has this name]].",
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
  "Visit [the site](https://lydie.co).",
  "",
  "See [[No page has this name]].Last line",
  "",
].join("\n");

// One dot, as a file inside its address.
const DOT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Router = ReturnType<typeof useRouter>;

export async function runProbe(
  core: Core,
  router: Router,
  mode: "full" | "speed" = "full",
): Promise<void> {
  // It makes and edits pages: never where they could reach an account.
  if (core.hosted || (cloud && cloud.session.state.get().status !== "signed-out")) {
    write("plume-probe.json", JSON.stringify({ passed: false, steps: [], refused: true }));
    console.warn("plume probe: refused, there is an account on this phone");
    return;
  }
  if (mode === "speed") return runSpeed(core, router);
  const steps: { name: string; ok: boolean; detail: string }[] = [];
  const check = (name: string, ok: boolean, detail: unknown = "") =>
    steps.push({ name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  let view: ProbeView | null = null;
  let docId = "";
  const formats: EditorFormatState[] = [];
  const reported: string[] = [];
  const flushes: string[] = [];
  const timings: { name: string; ms: number; bytes?: number }[] = [];
  const links: string[] = [];
  const errors: string[] = [];
  let typeahead: { trigger: string; query: string } | null = null;
  let rows: ProbeRow[] = [];
  (globalThis as { __plumeProbe?: ProbeHooks }).__plumeProbe = {
    timing: (name, ms, bytes) => void timings.push({ name, ms: round(ms), bytes }),
    linked: (result) => void links.push(result),
    typeahead: (state) => {
      typeahead = state;
    },
    rows: (shown) => {
      rows = shown;
    },
    error: (message) => void errors.push(message),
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
    // Saved from the changed blocks alone: what saving the whole document would have written.
    const whole = await native().document();
    const fromWhole = whole
      ? save({ original: parse(START), doc: JSON.parse(whole.json) as { type: string } }).source
      : null;
    const paths = timings
      .filter((entry) => entry.name.startsWith("save on Hermes"))
      .map((entry) => entry.name);
    check(
      "the save from the changed blocks equals the whole document's, and took the changes' way",
      fromWhole === saved && paths.length > 0 && paths.every((name) => name.endsWith("(changes)")),
      { paths, same: fromWhole === saved },
    );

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
    const state = () => native().probe([]);
    const firstLine = "Intro changed elsewhere and typed";

    // Mod-k: PlumeKit's sheet with the link's address; Done sets the new one.
    const asked = await native().probe([
      { op: "select", text: "Visit ", from: 6, length: 8 },
      { op: "key", text: "Meta-k" },
    ]);
    await pause(700);
    await moment("link-sheet");
    const sheet = (await state()).sheet;
    await native().probe([{ op: "sheet", text: "https://plume.dev" }]);
    await pause(700);
    await native().handle.flush();
    const relinked = await waitFor(
      body,
      (markdown) => markdown?.includes("[the site](https://plume.dev)") ?? false,
      5_000,
    );
    check(
      "Mod-k opens a sheet with the link's address, and Done changes it",
      sheet === "https://lydie.co" &&
        (relinked?.includes("[the site](https://plume.dev)") ?? false),
      {
        sheet,
        failures: asked.failures,
        line: relinked?.split("\n").find((line) => line.startsWith("Visit")),
      },
    );

    // A wiki link to a page that does not exist: the WebView's haptic warning, nothing opened.
    const seen = links.length;
    const entered = await native().probe([
      { op: "select", text: "See ", from: 5, length: 0 },
      { op: "key", text: "Meta-Enter" },
    ]);
    await waitFor(
      async () => links.length,
      (count) => count > seen,
      3_000,
    );
    check(
      "Mod-Enter on a link to a missing page warns, as a tap in the WebView does",
      links[seen] === "missing",
      { links: links.slice(seen), failures: entered.failures },
    );

    // `[[` lists pages; the first is picked from the list itself.
    const roadmap = createPage(core);
    await roadmap.created;
    await renamePage(core, roadmap.id, "Roadmap");
    await native().probe([
      { op: "caret", text: firstLine, at: "end" },
      { op: "press", text: " [[Road" },
    ]);
    await waitFor(
      async () => rows,
      (shown) => shown.length > 0,
      3_000,
    );
    await moment("wiki-picker");
    const listed = rows.map((row) => row.title);
    const places = rows.map((row) => row.place);
    const reportedTypeahead = typeahead;
    rows[0]?.pick();
    await pause(400);
    await native().handle.flush();
    const linked = await waitFor(
      body,
      (markdown) => markdown?.startsWith(`${firstLine} [[Roadmap]]`) ?? false,
      5_000,
    );
    check(
      "typing [[Road lists pages, and picking the first puts [[Roadmap]] in the text",
      listed[0] === "Roadmap" &&
        places.length > 0 &&
        places.every((place) => place !== null) &&
        linked?.startsWith(`${firstLine} [[Roadmap]]\n`) === true,
      { typeahead: reportedTypeahead, listed, places, first: linked?.split("\n")[0] },
    );

    // `/` lists block kinds; picking one turns the line into it.
    await native().probe([
      { op: "caret", text: firstLine, at: "end" },
      { op: "press", text: "\n/quo" },
    ]);
    await waitFor(
      async () => rows,
      (shown) => shown[0]?.title === "Blockquote",
      3_000,
    );
    await moment("slash-menu");
    const kinds = rows.map((row) => row.title);
    rows[0]?.pick();
    await pause(400);
    await native().probe([{ op: "press", text: "Quoted" }]);
    await native().handle.flush();
    const quoted = await waitFor(
      body,
      (markdown) => markdown?.includes("\n> Quoted\n") ?? false,
      5_000,
    );
    check(
      "typing /quo lists Blockquote first, and picking it makes a quote",
      kinds[0] === "Blockquote" && (quoted?.includes("\n> Quoted\n") ?? false),
      { kinds, around: quoted?.split("\n").slice(0, 4) },
    );

    // A table is a grid: typing in a cell, Tab to the next, typing over what Tab selected.
    const celled = await native().probe([
      { op: "cell", text: "1" },
      { op: "cellPress", text: "0" },
      { op: "cellKey", text: "Tab" },
      { op: "cellPress", text: "two" },
    ]);
    await moment("table-grid");
    await native().handle.flush();
    const table = await waitFor(
      body,
      (markdown) => markdown?.includes("| 10 | two |") ?? false,
      5_000,
    );
    check(
      "typing in a table's cell and Tab to the next save both into the Markdown table",
      celled.failures.length === 0 &&
        celled.mismatch === null &&
        (table?.includes("| 10 | two |") ?? false),
      {
        failures: celled.failures,
        mismatch: celled.mismatch,
        table: table?.split("\n").filter((line) => line.startsWith("|")),
      },
    );
    await native().probe([{ op: "focus" }]);

    // A body saved elsewhere while edits are not yet reported is dropped; the edits win.
    const unsaved = await native().probe([
      { op: "caret", text: firstLine, at: "end" },
      { op: "press", text: " unsaved" },
    ]);
    const other = (await body())!.replace(firstLine, "Intro from elsewhere again");
    await saveBody(core, id, other);
    await pause(1_200);
    const kept = await state();
    const won = await waitFor(body, (markdown) => markdown?.includes(" unsaved") ?? false, 5_000);
    check(
      "a body from elsewhere is dropped while there are unsaved edits, and the edits are saved",
      kept.texts.some((text) => text.includes(" unsaved")) &&
        kept.loads === unsaved.loads &&
        (won?.includes(" unsaved") ?? false),
      { loads: [unsaved.loads, kept.loads], first: won?.split("\n")[0] },
    );
    // The engine is beside the text view: a key must not wait for this thread.
    await native().probe([
      { op: "caret", text: (await native().probe([])).texts[0]!, at: "end" },
      { op: "typeLater", text: " while busy" },
    ]);
    const freeAt = Date.now() + 1_500;
    while (Date.now() < freeAt);
    const unaided = await native().probe([]);
    check(
      "keys are taken while JavaScript is busy",
      (unaided.timings.typedAt ?? Infinity) < freeAt - 500 &&
        unaided.texts[0]!.endsWith(" while busy") &&
        unaided.mismatch === null,
      {
        text: unaided.texts[0],
        ahead: freeAt - (unaided.timings.typedAt ?? 0),
        slowest: unaided.timings.typedSlowestMs,
      },
    );
    check("the native view reported no errors", errors.length === 0, errors);

    // Ends scrolled into the page, the title gone under the bar.
    again = await native().probe([{ op: "caret", text: "Line 20", at: "end" }, { op: "show" }]);

    // An empty page shows the WebView's placeholder; it goes with the first letter.
    const empty = createPage(core);
    await empty.created;
    const page = id;
    docId = empty.id;
    view = null;
    router.push({ pathname: "/d/[id]", params: { id: empty.id } });
    await until(() => view !== null, 10_000, "the empty page did not open in the native view");
    await pause(500);
    await moment("placeholder");
    const blank = await native().probe([]);
    const typed2 = await native().probe([{ op: "focus" }, { op: "press", text: "x" }]);
    await pause(300);
    const written = await native().probe([]);
    check(
      "an empty page shows the placeholder until something is typed",
      blank.placeholder && !written.placeholder,
      {
        blank: blank.placeholder,
        written: written.placeholder,
        texts: typed2.texts,
      },
    );
    await native().probe([{ op: "backspace" }]);
    router.back();
    await pause(800);

    const pictured = createPage(core);
    view = null;
    docId = pictured.id;
    await pictured.created;
    await saveBody(core, pictured.id, `![dot](${DOT})\n\n![gone](no-such-file.png)\n`);
    router.push({ pathname: "/d/[id]", params: { id: pictured.id } });
    await until(() => view !== null, 10_000, "the page with images did not open");
    let images: string[] = [];
    for (let tries = 0; tries < 20 && !images.includes("loaded"); tries++) {
      await pause(200);
      ({ images } = await native().probe([]));
    }
    check(
      "an image loads where JavaScript says, and one that is nowhere shows as failed",
      images.join() === "loaded,failed",
      images,
    );
    router.back();
    await pause(800);
    docId = page;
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
  write("plume-probe.json", JSON.stringify(result, null, 2));
  console.log("plume probe", result.passed ? "passed" : "failed");
}

// A long page: what opening it and saving a keystroke cost, on each side of the bridge.
async function runSpeed(core: Core, router: Router): Promise<void> {
  const result: Record<string, unknown> = {};
  const hooks: { name: string; ms: number; bytes?: number }[] = [];
  let view: ProbeView | null = null;
  let docId = "";
  (globalThis as { __plumeProbe?: Partial<ProbeHooks> }).__plumeProbe = {
    attach: (id, attached) => {
      if (id === docId) view = attached;
    },
    timing: (name, ms, bytes) => void hooks.push({ name, ms: round(ms), bytes }),
    format: () => {},
    flushed: () => {},
    document: () => {},
    linked: () => {},
    typeahead: () => {},
    rows: () => {},
    error: (message) => void hooks.push({ name: `error: ${message}`, ms: 0 }),
  };
  const lines: string[] = [];
  let blocks = 0;
  for (let index = 0; blocks < 2_000; index++) {
    if (index % 200 === 100) {
      lines.push(
        `| Part | Runs in |\n| --- | --- |\n| Engine ${index} | Hermes |\n| Adapter | UITextView |`,
      );
      blocks += 6;
    } else if (index % 20 === 0) {
      lines.push(`## Section ${index / 20 + 1}`);
      blocks++;
    } else if (index % 7 === 0) {
      lines.push("- One\n- Two\n- Three");
      blocks += 3;
    } else {
      lines.push(
        `Paragraph ${index}. The quick brown fox jumps over the lazy dog, **boldly**, and keeps on running.`,
      );
      blocks++;
    }
  }
  const markdown = `${lines.join("\n\n")}\n`;
  const time = <T>(name: string, run: () => T): T => {
    const started = performance.now();
    const value = run();
    result[name] = round(performance.now() - started);
    return value;
  };
  result.blocks = blocks;
  result.markdownBytes = markdown.length;
  const parsed = time("parseMs (Hermes, @lydie/markdown)", () => parse(markdown));
  const json = time("toJSONAndStringifyMs (Hermes)", () => JSON.stringify(parsed.doc.toJSON()));
  result.jsonBytes = json.length;
  time("saveUnchangedMs (Hermes)", () =>
    save({ original: parsed, doc: JSON.parse(json) as { type: string } }),
  );
  const tree = time("JSONParseMs (Hermes)", () => JSON.parse(json) as Record<string, unknown>);
  time("nodeFromJSONMs (Hermes)", () => schema.nodeFromJSON(tree));
  time("parseAgainMs (Hermes, warm)", () => parse(markdown));
  time("undrawnNodeMs (Hermes, cached parse)", () => undrawnNode(markdown));
  const edited = JSON.parse(json) as { content: { content?: { text?: string }[] }[] };
  const middle = edited.content[Math.floor(edited.content.length / 2)]!;
  if (middle.content?.[0]?.text) middle.content[0].text += "x";
  const changed = JSON.stringify(edited);
  time("saveOneBlockChangedMs (Hermes, JSON.parse included)", () =>
    save({ original: parsed, doc: JSON.parse(changed) as { type: string } }),
  );
  try {
    const { id, created } = createPage(core);
    docId = id;
    await created;
    let started = performance.now();
    await saveBody(core, id, markdown);
    result["saveBodyMs (store write, links indexed)"] = round(performance.now() - started);
    started = performance.now();
    router.push({ pathname: "/d/[id]", params: { id } });
    await until(() => view !== null, 20_000, "the native view did not attach");
    result["pushToViewMs (JS: screen, parse, JSON, native open)"] = round(
      performance.now() - started,
    );
    await pause(1_500);
    const native = view as unknown as ProbeView;
    const opened = await native.probe([]);
    result.native = opened.timings;
    started = performance.now();
    await native.probe([
      { op: "focus" },
      // At the end of that paragraph: "... and keeps on running.y"
      { op: "caret", text: "Paragraph 601.", at: "end" },
      { op: "press", text: "y" },
    ]);
    result["keystrokeRoundTripMs (JS to native and back)"] = round(performance.now() - started);
    started = performance.now();
    await native.handle.flush();
    result["flushToSavedMs (native document, bridge, Hermes save, onChange)"] = round(
      performance.now() - started,
    );
    started = performance.now();
    const [row] = await waitFor(
      () => core.store.query(queries.getDoc(id)),
      (rows) => rows[0]?.body?.markdown.includes("keeps on running.y") ?? false,
      10_000,
    );
    result["savedToStoreMs (after onChange)"] = round(performance.now() - started);
    result.saved = row?.body?.markdown.includes("keeps on running.y") ?? false;
    result.nativeAfterSave = (await native.probe([])).timings;
    // What the same save cost before: the whole document across the bridge, then `save`.
    started = performance.now();
    const whole = await native.document();
    result["wholeDocumentCrossingMs (native document, bridge)"] = round(
      performance.now() - started,
    );
    result.wholeDocumentBytes = whole?.json.length ?? null;
    if (whole) {
      time("wholeDocumentSaveMs (Hermes, JSON.parse included)", () =>
        save({ original: parsed, doc: JSON.parse(whole.json) as { type: string } }),
      );
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  result.hooks = hooks;
  write("plume-probe.json", JSON.stringify({ speed: result }, null, 2));
}

// `File.write` writes over what is there without cutting it short.
function write(name: string, text: string) {
  const file = new File(Paths.document, name);
  if (file.exists) file.delete();
  file.write(text);
}

// A state worth a screenshot: its name goes to Documents/plume-probe-moment.txt for a watching
// script, which has a moment to take it.
async function moment(name: string) {
  write("plume-probe-moment.txt", name);
  await pause(1_500);
}

const round = (ms: number) => Math.round(ms * 10) / 10;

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
