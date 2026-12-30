// The body of verify.sh, which holds the turn (scripts/heavy.sh).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { $ } from "bun";

import { serveAccounts } from "../../packages/host/test/account-server.ts";
import { serveHostSuite } from "../../packages/runtime/conformance/host/server.ts";
import { differing } from "./pictures.ts";
import { symbolsIn } from "./symbols.ts";

const here = import.meta.dir;
const root = join(here, "../..");
const RECORDINGS = join(root, "packages/contract/generated/screens/recordings");
const LOGS = join(here, "build/logs");
const SHARED = "lydie-shared";
const ID = "co.lydie.app";
// A simulator grows with each run and never shrinks.
const ERASE_OVER_MB = 4_000;

const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"));
const asked = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const HOST_CHECKS = [
  "globals",
  "selftest",
  "keychain",
  "wiring",
  "photos",
  "leaving",
  "comments",
  "saving",
  "kill",
  "drawn",
  "pictures",
];
for (const flag of flags)
  if (!["core", "host", "accept", ...HOST_CHECKS].includes(flag.slice(2)))
    throw new Error(`There is no ${flag}`);

const recordings = readdirSync(RECORDINGS)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -5))
  .sort();
const contractOf = (recording: string) => recording.split("-")[0]!;
const contracts = [...new Set(recordings.map(contractOf))];

type Test = { file: string; path: string; recording: string | null };
const tests: Test[] = readdirSync(join(here, "UITests"))
  .filter((name) => name.endsWith("Tests.swift"))
  .flatMap((file) => {
    const text = readFileSync(join(here, "UITests", file), "utf8");
    const found: Test[] = [];
    let name = "";
    for (const line of text.split("\n")) {
      name = /^final class (\w+)/.exec(line)?.[1] ?? name;
      const method = /^ {4}func (test\w+)\(/.exec(line)?.[1];
      if (method)
        found.push({
          file,
          path: `${name}/${method}`,
          recording: /play\("([\w-]+)"/.exec(line)?.[1] ?? null,
        });
    }
    return found;
  });

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
let failures = 0;
const say = (ok: boolean, name: string, why = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${why ? `\n      ${why.slice(0, 400)}` : ""}`);
};

// What was asked for: contracts by name, or a file of tests (PageText).
const wanted: Test[] = [];
const onlyHost = asked.length === 0 && flags.length > 0;
const names = onlyHost ? [] : asked.length > 0 ? asked : contracts;
let missing = 0;
for (const name of names) {
  const one = tests.find(({ recording }) => recording === name);
  if (one) {
    wanted.push(one);
    continue;
  }
  const own = tests.filter(({ recording }) => recording && contractOf(recording) === name);
  const file = tests.filter((test) => test.file === `${capital(name)}Tests.swift`);
  if (own.length === 0 && file.length === 0 && !contracts.includes(name))
    throw new Error(`There is no contract ${name}, nor UITests/${capital(name)}Tests.swift`);
  wanted.push(...(own.length > 0 ? own : file));
  for (const recording of recordings)
    if (contractOf(recording) === name && !own.some((test) => test.recording === recording)) {
      missing++;
      console.log(`no test  ${recording}`);
    }
}
if (asked.length === 0 && !onlyHost)
  // The hosted ones need a server, and are asked for by name.
  wanted.push(...tests.filter(({ recording, file }) => !recording && !file.startsWith("Hosted")));

async function simulator(): Promise<string> {
  const { devices } = (await $`xcrun simctl list devices -j`.json()) as {
    devices: Record<string, { name: string; udid: string; isAvailable: boolean }[]>;
  };
  const known = Object.values(devices)
    .flat()
    .find((device) => device.name === SHARED && device.isAvailable);
  return known?.udid ?? (await $`xcrun simctl create ${SHARED} ${"iPhone 17"}`.text()).trim();
}

async function replay(udid: string, app: string): Promise<void> {
  const files = [...new Set(wanted.map(({ file }) => file))];
  const env = {
    ...process.env,
    SIMULATOR: udid,
    TESTS_OF: ["Player.swift", ...files].map((file) => `UITests/${file}`).join(" "),
  };
  const run = await $`./replay.sh -only ${wanted.map(({ path }) => path)}`
    .cwd(here)
    .env(env)
    .nothrow()
    .quiet();
  const text = run.stdout.toString() + run.stderr.toString();
  writeFileSync(join(LOGS, "verify.log"), text);
  const lines = text.split("\n");
  const notCompiled = lines.filter((line) => /^\/.*error:/.test(line) && !line.includes("-["));
  if (!text.includes("Test Suite")) {
    say(false, "the tests compile", notCompiled.slice(0, 5).join("\n      ") || text.slice(-400));
    return;
  }
  for (const { path, recording } of wanted) {
    const [suite, method] = path.split("/");
    const at = `[LydieUITests.${suite} ${method}]`;
    const passed = lines.some((line) => line.includes(`'-${at}' passed`));
    const error = lines.find((line) => line.includes(at) && line.includes("error:"));
    const first =
      (recording && lines.find((line) => line.startsWith(`REPLAY   ${recording} `))) ||
      error?.replace(/^.*?: error: -\[.*?\] : /, "") ||
      "it did not run to its end";
    say(passed, recording ?? path, passed ? "" : first.replace(/^REPLAY +/, ""));
  }
  await $`xcrun simctl uninstall ${udid} ${app}.uitests.xctrunner`.nothrow().quiet();
}

// One of the app's own checks, which leave a file of JSON.
const dataOf = async (udid: string) =>
  (await $`xcrun simctl get_app_container ${udid} ${ID} data`.text()).trim();
async function check(udid: string, args: string[], isQuiet = false): Promise<string[]> {
  const data = await dataOf(udid);
  const file = join(data, "Documents/selftest.json");
  rmSync(file, { force: true });
  await $`xcrun simctl launch --terminate-running-process ${udid} ${ID} ${args}`
    .env({ ...process.env, SIMCTL_CHILD_JSC_useJIT: "false" })
    .quiet();
  const until = Date.now() + 300_000;
  while (!existsSync(file) && Date.now() < until) await Bun.sleep(250);
  const name = args[0]!.slice(1);
  if (!existsSync(file)) {
    say(false, name, "no answer in five minutes");
    return [];
  }
  const { checks } = JSON.parse(readFileSync(file, "utf8")) as {
    checks: { name: string; ok: boolean; detail: string }[];
  };
  for (const each of checks) if (!each.ok) say(false, `${name}: ${each.name}`, each.detail);
  const names = checks.map((each) => each.name);
  if (isQuiet) return names;
  for (const each of checks) if (/: [\d.]+$/.test(each.name)) console.log(`      ${each.name}`);
  const fine = checks.filter(({ ok }) => ok).length;
  console.log(`${fine === checks.length ? "pass" : "    "}  ${name}: ${fine} of ${checks.length}`);
  return names;
}

// A server's log must tell this app from the others, and its floor for old versions reads `Lydie-Client`.
function says(callers: Awaited<ReturnType<typeof serveAccounts>>["callers"]) {
  const calls = callers.filter(({ path }) => /^\/(v1|auth|sync)\//.test(path));
  const silent = calls.filter(
    ({ path, agent, client }) =>
      !/(^| )lydie-ios\/[\d.]+ \(\d+\)$/.test(agent ?? "") ||
      (!path.startsWith("/sync/") && !/^mobile\/[\d.]+$/.test(client ?? "")),
  );
  const seen = new Set(calls.map(({ path }) => path.split("/").slice(0, 3).join("/")));
  const isFine =
    silent.length === 0 && ["/v1/sync", "/sync/stream"].every((path) => seen.has(path));
  say(
    isFine,
    `${calls.length} requests say which app they are from`,
    isFine ? "" : `${JSON.stringify(silent.slice(0, 3))} of ${[...seen].join(" ")}`,
  );
  writeFileSync(join(LOGS, "callers.json"), JSON.stringify(calls, null, 1));
}

// The app is left while somebody types, and ended a moment later: 15 times, each on a new folder.
async function kill(udid: string) {
  const documents = join(await dataOf(udid), "Documents");
  for (const ms of [0, 50, 100, 250, 500])
    for (let round = 0; round < 3; round++) {
      const folder = `kill-${ms}-${round}`;
      const typed = join(documents, folder, "typed.json");
      const count = () =>
        existsSync(typed)
          ? (JSON.parse(readFileSync(typed, "utf8")) as { typed: unknown[] }).typed.length
          : 0;
      await $`xcrun simctl launch --terminate-running-process ${udid} ${ID} -kill write ${folder}`
        .env({ ...process.env, SIMCTL_CHILD_JSC_useJIT: "false" })
        .quiet();
      const until = Date.now() + 40_000;
      // Not always after the same kind of value.
      while (count() < 18 + round && Date.now() < until) await Bun.sleep(20);
      await $`xcrun simctl launch ${udid} com.apple.Preferences`.quiet();
      await Bun.sleep(ms);
      await $`xcrun simctl terminate ${udid} ${ID}`.nothrow().quiet();
      await check(udid, ["-kill", "read", folder, String(ms)], true);
      rmSync(join(documents, folder), { recursive: true, force: true });
    }
  console.log("      killed 15 times after it was left");

  const lost: number[] = [];
  // The last ten with a finger that scrolls from the last letter on.
  for (let round = 0; round < 40; round++) {
    const how = [String(700 + (round % 30) * 97), ...(round < 30 ? [] : ["scroll"])];
    const folder = `kill-now-${round}`;
    // At another place in the second between two saves each time.
    await $`xcrun simctl launch --terminate-running-process ${udid} ${ID} -kill now ${folder} ${how}`
      .env({ ...process.env, SIMCTL_CHILD_JSC_useJIT: "false" })
      .quiet();
    const isOver = async () =>
      existsSync(join(documents, folder, "letters.txt")) &&
      !(await $`xcrun simctl spawn ${udid} launchctl list`.quiet().text()).includes(
        `UIKitApplication:${ID}[`,
      );
    const until = Date.now() + 40_000;
    while (!(await isOver()) && Date.now() < until) await Bun.sleep(200);
    const names = await check(udid, ["-kill", "lost", folder], true);
    lost.push(...names.flatMap((name) => /lost: (\d+)$/.exec(name)?.[1] ?? []).map(Number));
    rmSync(join(documents, folder), { recursive: true, force: true });
  }
  lost.sort((a, b) => a - b);
  console.log(
    `      killed ${lost.length} times in the middle of a word: ${lost[lost.length >> 1]} ms of typing lost, ${lost.at(-1)} ms at most`,
  );
}

// One picture of each of these, light and dark, against the ones in pictures/. `--accept` takes new ones.
async function pictures(udid: string) {
  const [taken, kept] = [join(LOGS, "pictures"), join(here, "pictures")];
  rmSync(taken, { recursive: true, force: true });
  mkdirSync(taken, { recursive: true });
  mkdirSync(kept, { recursive: true });
  await $`xcrun simctl status_bar ${udid} override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4`.quiet();
  for (const what of ["home", "page", "pageTitle", "pageEnd", "collection"]) {
    await $`xcrun simctl ui ${udid} appearance light`.quiet();
    await check(udid, ["-pictures", what], true);
    for (const mode of ["light", "dark"]) {
      await $`xcrun simctl ui ${udid} appearance ${mode}`.quiet();
      if (mode === "dark") await Bun.sleep(1500);
      const name = `${what}-${mode}.png`;
      await $`xcrun simctl io ${udid} screenshot ${join(taken, name)}`.quiet();
      // A pixel for a point is enough to tell one icon from another.
      await $`sips -Z 874 ${join(taken, name)}`.quiet();
      if (flags.includes("--accept")) await $`cp ${join(taken, name)} ${join(kept, name)}`;
      const other = await differing(join(taken, name), join(kept, name));
      say(other === null, `picture ${name}`, other ?? "");
    }
  }
  await $`xcrun simctl ui ${udid} appearance light`.quiet();
}

const since = Date.now();
const seconds = (from: number) => `${Math.round((Date.now() - from) / 1000)} s`;
mkdirSync(LOGS, { recursive: true });
const built = await $`./build.sh -app`.cwd(here).nothrow().quiet();
if (built.exitCode !== 0) {
  console.log(`FAIL  the app builds\n${built.stdout.toString()}${built.stderr.toString()}`);
  process.exit(1);
}
console.log(`built in ${seconds(since)}`);

const udid = await simulator();
const run = Date.now();
try {
  await $`xcrun simctl bootstatus ${udid} -b`.quiet();
  // Without what a run before left.
  await $`xcrun simctl uninstall ${udid} ${ID}`.nothrow().quiet();
  await $`xcrun simctl install ${udid} build/Lydie.app`.cwd(here).quiet();
  if (flags.includes("--core"))
    await check(udid, ["-conformance", join(root, "packages/runtime/conformance")]);
  const isAsked = (name: string) => flags.includes("--host") || flags.includes(`--${name}`);
  for (const name of HOST_CHECKS.filter(isAsked)) {
    if (name === "globals") {
      const server = await serveHostSuite();
      await check(udid, ["-globals", server.address]);
      await server.stop();
    } else if (["leaving", "comments", "saving"].includes(name)) {
      const accounts = await serveAccounts();
      await check(udid, [`-${name}`, accounts.address]);
      if (name === "leaving") says(accounts.callers);
      await accounts.stop();
    } else if (name === "kill") await kill(udid);
    else if (name === "pictures") await pictures(udid);
    else if (name === "drawn") await check(udid, ["-drawn", symbolsIn(root).join(",")]);
    else await check(udid, [`-${name}`]);
  }
  if (wanted.length > 0) await replay(udid, ID);
} finally {
  await $`xcrun simctl uninstall ${udid} ${ID}`.nothrow().quiet();
  await $`xcrun simctl shutdown ${udid}`.nothrow().quiet();
  const folder = `${process.env.HOME}/Library/Developer/CoreSimulator/Devices/${udid}`;
  const size = Number((await $`du -sm ${folder}`.nothrow().quiet().text()).split("\t")[0]);
  if (size > ERASE_OVER_MB) await $`xcrun simctl erase ${udid}`.nothrow().quiet();
}
console.log(
  `${failures === 0 ? "All pass" : `${failures} failed`}${missing ? `, ${missing} without a test` : ""}: ${wanted.length} tests in ${seconds(run)}. Log: apps/ios/build/logs/verify.log`,
);
process.exit(failures === 0 ? 0 : 1);
