// The phone's recordings in Lydie's web editor, with every TipTap extension around the preset
// (page.tsx), in a browser: after each step the page, the selection and the toolbar are the engine's.
// Where they are not, ledger.json says why. BROWSER=webkit runs the other engine.
import { expect, test } from "bun:test";
import { join } from "node:path";

import viewLedger from "@lydie/plume-web/testing/e2e/ledger.json";
import { replayInBrowser, stepsKnown } from "@lydie/plume-web/testing/e2e/replay";
import type { Difference } from "@lydie/plume-web/testing/e2e/replay";
import { recorded } from "@lydie/plume-web/testing/read-recordings";
import { stepsOf } from "@lydie/plume-web/testing/recordings";
import type { Recorded } from "@lydie/plume-web/testing/recordings";
import type { Outcome } from "@lydie/plume-web/testing/web";

import ledger from "./ledger.json";
import { runsOf } from "./runs";

const browser = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const differences = [
  ...ledger.accepted,
  ...ledger.toFix,
  ...viewLedger.accepted,
] as unknown as Difference[];

const conformance = (name: string) => join(import.meta.dir, `../../${name}/conformance`);
const recordings = recorded(conformance("plume-lydie"));
const notDriven = new Set(
  (ledger.notDriven as { browser?: string; recordings: string[] }[])
    .filter((group) => !group.browser || group.browser === browser)
    .flatMap((group) => group.recordings),
);

// In the words and on the page the web editor has: folds are "open" and "closed", and a page that ends
// in anything but a line has one after it from the start.
function adapted(script: Recorded): Recorded | null {
  if (notDriven.has(script.name)) return null;
  const text = JSON.stringify(script)
    .replaceAll('"fold":"-"', '"fold":"closed"')
    .replaceAll('"fold":"+"', '"fold":"open"');
  const own = JSON.parse(text) as Recorded;
  const content = own.doc.content as { type: string }[];
  if (content.at(-1)?.type !== "paragraph") content.push({ type: "paragraph" });
  return own;
}

type JSONSelection = { type: string; anchor: number; head?: number };

// The web selects cells with prosemirror-tables, and one whole block as a node.
function inEngineWords(web: Outcome, engine: Outcome): Outcome {
  const own = web.selection as JSONSelection;
  const wanted = engine.selection as JSONSelection;
  if (own.type === "cell") return { ...web, selection: { ...own, type: "plumeCells" } };
  const sameBlock =
    own.type === "node" &&
    wanted.type === "plumeBlocks" &&
    wanted.anchor === own.anchor &&
    wanted.head === own.anchor;
  if (!sameBlock) return web;
  const { block, containers, can } = engine.format;
  return { ...web, selection: wanted, format: { ...web.format, block, containers, can } };
}

replayInBrowser({
  root: join(import.meta.dir, ".."),
  dir: conformance("plume-lydie"),
  adapt: adapted,
  runsOf,
  blankSchema: "lydie",
  more: true,
  known: stepsKnown(differences),
  same: inEngineWords,
});

const names = new Set(recordings.map(({ name }) => name));

test("every recording is replayed, or is in the ledger with the reason it cannot be", () => {
  const cannot = recordings
    .filter((script) => !stepsOf(script, true, browser === "chromium"))
    .map(({ name }) => name);
  expect(cannot.filter((name) => !notDriven.has(name))).toEqual([]);
  expect([...notDriven].filter((name) => !names.has(name))).toEqual([]);
  // One that differs in every ProseMirror view says so itself, and is not run (`differs`).
  const replayed = recordings.filter(({ name, differs }) => !differs && !notDriven.has(name));
  console.log(`${replayed.length} of ${recordings.length} recordings replayed`);
  expect(replayed.length).toBeGreaterThanOrEqual(ledger.replayed[browser]);
});

test("the ledger names no recording that is gone", () => {
  const listed = differences.flatMap(({ steps }) => Object.keys(steps));
  expect(listed.filter((name) => !names.has(name))).toEqual([]);
});

// Plume's own recordings are the same scripts with fewer commands around them, so Lydie's stand for them.
test("each of Plume's own recordings is here on Lydie's definition too", () => {
  const own = recorded(conformance("plume")).map(({ name }) => name);
  expect(own.filter((name) => !names.has(name))).toEqual([]);
});
