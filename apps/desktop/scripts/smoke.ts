// Smoke test of a packaged app: opens a folder of notes and proves the native parts load on this OS.
// The release workflow runs it against every build (the unpacked app, an installed NSIS app, the
// AppImage, the installed .deb).
//
// - The folder's database (better-sqlite3 + PowerSync's extension, in workers started from
//   app.asar.unpacked) indexes the notes: polled from here in the database files.
// - A note written after that reaches the database through the file watcher (@parcel/watcher).
// - The window shows the workspace and a row in the sidebar (`LYDIE_MEASURE`, src/main/measure.ts).
// - The app then quits by itself (`LYDIE_MEASURE_QUIT`; no signal needed, so this works the same on
//   Windows), closes its databases ("[lydie] databases closed") and exits with 0.
//
// bun scripts/smoke.ts <executable> [-- extra app arguments]
// Linux needs a display: run it under xvfb-run.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
// Markers that end up in the database only if the note was indexed.
const indexed = `smokeindexed${Date.now()}`;
const watched = `smokewatched${Date.now()}`;
for (let i = 1; i <= 5; i++) {
  writeFileSync(join(folder, `Note ${i}.md`), `# Note ${i}\n\n${i === 1 ? indexed : "Text."}\n`);
}

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
const fail = (message: string): never => {
  console.error(`::error::Smoke test failed: ${message}`);
  console.error(`--- app output ---\n${output}`);
  killTree();
  cleanUp();
  process.exit(1);
};

console.log(`Smoke test: ${executable} --open-folder=${folder}`);
const child = spawn(executable, [`--open-folder=${folder}`, ...extraArgs], {
  env: {
    ...process.env,
    LYDIE_USER_DATA: userData,
    LYDIE_DISABLE_UPDATER: "1",
    LYDIE_MEASURE: "1",
    // Time between the measurement and quitting, for the watcher check below.
    LYDIE_MEASURE_IDLE_MS: "25000",
    LYDIE_MEASURE_QUIT: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
const onOutput = (chunk: Buffer) => {
  const text = chunk.toString();
  output += text;
  process.stdout.write(text);
};
child.stdout.on("data", onOutput);
child.stderr.on("data", onOutput);
const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
let exitCode: number | null | undefined;
void exited.then((code) => {
  exitCode = code;
});

function killTree() {
  if (exitCode !== undefined || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
  } else {
    child.kill("SIGKILL");
  }
}

function cleanUp() {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Windows may still hold a file of a process that is exiting; the runner is thrown away.
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The bytes of the folder's database and its write-ahead log, where an indexed note's text is.
// (Read as files: bun:sqlite's SQLite cannot parse the schema's triggers.)
function databaseText(): string {
  const dir = join(userData, "workspaces");
  if (!existsSync(dir)) return "";
  let text = "";
  for (const name of readdirSync(dir).filter((n) => /\.sqlite(-wal)?$/.test(n))) {
    try {
      text += readFileSync(join(dir, name), "latin1");
    } catch {
      // Being created: try again.
    }
  }
  return text;
}

async function waitFor(what: string, ok: () => boolean) {
  while (!ok()) {
    if (exitCode !== undefined) fail(`the app exited (code ${exitCode}) before ${what}`);
    if (Date.now() - started > TIMEOUT_MS) fail(`timed out waiting for ${what}`);
    await sleep(250);
  }
  console.log(`[smoke] ${elapsed()}: ${what}`);
}

await waitFor("the folder was indexed into its database", () => databaseText().includes(indexed));
// The bridge subscribes to the watcher once the whole folder is indexed, a moment after the first
// note is in. A note written before that is not watched for, so write one every few seconds until
// one arrives.
const written: string[] = [];
let lastWrite = 0;
await waitFor("a note written later reached the database (file watcher)", () => {
  const text = databaseText();
  if (written.some((marker) => text.includes(marker))) return true;
  if (Date.now() - lastWrite > 3000) {
    const marker = `${watched}n${written.length + 1}`;
    writeFileSync(join(folder, `Watched ${written.length + 1}.md`), `# Watched\n\n${marker}\n`);
    written.push(marker);
    lastWrite = Date.now();
  }
  return false;
});
console.log(`[smoke] notes written for the watcher: ${written.length}`);

let measurement: { workspaceReadyAt: number | null; firstRowAt: number | null } | null = null;
await waitFor("the window reported its workspace (LYDIE_MEASURE)", () => {
  const line = output.split(/\r?\n/).find((l) => l.startsWith("LYDIE_MEASURE {"));
  if (!line) return false;
  measurement = JSON.parse(line.slice("LYDIE_MEASURE ".length)) as typeof measurement;
  return true;
});
if (!measurement!.workspaceReadyAt) fail("the window never marked the workspace ready");
if (!measurement!.firstRowAt) fail("the sidebar never showed a note");

const timer = setTimeout(() => fail("the app did not quit within 60 s"), 60_000);
const code = await exited;
clearTimeout(timer);
if (code !== 0) fail(`the app exited with code ${code}`);
if (!output.includes("[lydie] databases closed")) {
  fail('the app quit without "[lydie] databases closed"');
}
const errors = output
  .split(/\r?\n/)
  .filter((line) =>
    /\[lydie\] could not|\[vault\]|Error: Cannot find module|ERR_DLOPEN/.test(line),
  );
if (errors.length > 0) fail(`errors in the output:\n${errors.join("\n")}`);

cleanUp();
console.log(`[smoke] ${elapsed()}: passed`);
