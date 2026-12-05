// Smoke test of a packaged app: opens a folder of notes and proves the native parts load on this OS.
// The release workflow runs it against every build (the unpacked app, an installed NSIS app, the
// AppImage, the installed .deb).
//
// - The folder's database (better-sqlite3 + PowerSync's extension, in workers started from
//   app.asar.unpacked) indexes the notes: polled from here in the database files.
// - One note, written once while the rest of the folder is still being indexed, reaches the database
//   through the file watcher (@parcel/watcher), which must be listening before the index starts.
// - The window is visible and shows the workspace and a row in the sidebar (`LYDIE_MEASURE`,
//   src/main/measure.ts).
// - The app then quits by itself (`LYDIE_MEASURE_QUIT`; no signal needed, so this works the same on
//   Windows), closes its databases ("[lydie] databases closed") and exits with 0.
//
// bun scripts/smoke.ts <executable> [-- extra app arguments]
// Linux needs a display: run it under xvfb-run, and on a Wayland compositor (weston's headless one).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { databaseText, errorLines, sleep, startApp } from "./packaged-app.ts";

const [executableArg, ...rest] = process.argv.slice(2);
if (!executableArg) {
  console.error("usage: bun scripts/smoke.ts <executable> [-- extra app arguments]");
  process.exit(2);
}
const executable = resolve(executableArg);
const extraArgs = rest[0] === "--" ? rest.slice(1) : rest;
const TIMEOUT_MS = 180_000;

// The long path: Windows runners' temp folder is an 8.3 short name (C:\Users\RUNNER~1\...), and
// the file watcher reports long ones.
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-smoke-")));
const folder = join(root, "Notes");
const userData = join(root, "profile");
mkdirSync(folder);
mkdirSync(userData);
// Markers that end up in the database only if the note was indexed. Enough notes that indexing
// them (500 to a transaction) is still going on when the first are in: runners index 4000 in about
// half a second.
const NOTES = 15_000;
const run = Date.now();
const watched = `smokewatched${run}`;
for (let i = 1; i <= NOTES; i++) {
  writeFileSync(join(folder, `Note ${i}.md`), `# Note ${i}\n\nsmokeindexed${run}n${i}.\n`);
}
const indexedCount = () =>
  new Set(databaseText(userData).match(new RegExp(`smokeindexed${run}n\\d+\\.`, "g"))).size;

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
const fail = (message: string): never => {
  console.error(`::error::Smoke test failed: ${message}`);
  console.error(`--- app output ---\n${app.output()}`);
  app.kill();
  cleanUp();
  process.exit(1);
};

console.log(`Smoke test: ${executable} --open-folder=${folder}`);
const app = startApp(executable, [`--open-folder=${folder}`, ...extraArgs], {
  LYDIE_USER_DATA: userData,
  LYDIE_DISABLE_UPDATER: "1",
  LYDIE_MEASURE: "1",
  // Time between the measurement and quitting, for the watcher check below.
  LYDIE_MEASURE_IDLE_MS: "25000",
  LYDIE_MEASURE_QUIT: "1",
});

function cleanUp() {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Windows may still hold a file of a process that is exiting; the runner is thrown away.
  }
}

async function waitFor(what: string, ok: () => boolean, everyMs = 250) {
  while (!ok()) {
    if (app.exitCode() !== undefined) {
      fail(`the app exited (code ${app.exitCode()}) before ${what}`);
    }
    if (Date.now() - started > TIMEOUT_MS) fail(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
  console.log(`[smoke] ${elapsed()}: ${what}`);
}

await waitFor(
  "the first notes were indexed into the folder's database",
  () => databaseText(userData).includes(`smokeindexed${run}n`),
  20,
);
// Written once, on purpose: a note that is missed here is a change a person loses until the folder
// is opened again. The folder has been scanned by now, so only the watcher can report the note. Not
// earlier: on Windows @parcel/watcher says it is subscribed just before it listens.
const writtenAt = Date.now();
writeFileSync(join(folder, "Watched.md"), `# Watched\n\n${watched}\n`);
// Counted after the write: when some are still missing, the index was certainly running.
const before = indexedCount();
console.log(`[smoke] ${elapsed()}: wrote one note with ${before} of ${NOTES} indexed`);
if (before === NOTES) {
  console.log(
    "::warning::Indexing was already done: this run did not test a change made during it",
  );
}
await waitFor("the note written once reached the database (file watcher)", () =>
  databaseText(userData).includes(watched),
);
await waitFor("the whole folder was indexed", () => indexedCount() === NOTES);

let measurement: {
  workspaceReadyAt: number | null;
  firstRowAt: number | null;
  visible: boolean;
} | null = null;
await waitFor("the window reported its workspace (LYDIE_MEASURE)", () => {
  const line = app
    .output()
    .split(/\r?\n/)
    .find((l) => l.startsWith("LYDIE_MEASURE {"));
  if (!line) return false;
  measurement = JSON.parse(line.slice("LYDIE_MEASURE ".length)) as typeof measurement;
  return true;
});
if (!measurement!.workspaceReadyAt) fail("the window never marked the workspace ready");
if (!measurement!.firstRowAt) fail("the sidebar never showed a note");
if (!measurement!.visible) fail("the window is not visible");
console.log(
  `[smoke] the note was written ${writtenAt - measurement!.firstRowAt!} ms after the first sidebar row`,
);

const timer = setTimeout(() => fail("the app did not quit within 60 s"), 60_000);
const code = await app.exited;
clearTimeout(timer);
if (code !== 0) fail(`the app exited with code ${code}`);
if (!app.output().includes("[lydie] databases closed")) {
  fail('the app quit without "[lydie] databases closed"');
}
const errors = errorLines(app.output());
if (errors.length > 0) fail(`errors in the output:\n${errors.join("\n")}`);

cleanUp();
console.log(`[smoke] ${elapsed()}: passed`);
