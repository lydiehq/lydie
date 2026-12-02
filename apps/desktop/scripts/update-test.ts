// Tests that an installed app updates itself: an old version finds a newer one on a local server,
// downloads it, and is the new version after it quits, with the person's folder still open.
//
// bun scripts/update-test.ts build            after `bun run build`: packages both versions for this
//                                             OS and arch into dist/update-test/{old,new}. The same
//                                             source; the new one has the next version number.
// bun scripts/update-test.ts run <target>     nsis, appimage or deb. CI only: it installs Lydie on
//                                             the machine and, on Windows, uses the real profile.
//                                             Linux needs a display (xvfb-run).
//                                             --quick: only 1 and 2 below.
//
// nsis and appimage:
// 1. The server sends damaged files: the app refuses the update (sha512) and stays the old version.
// 2. A normal update: downloaded as a difference (range requests), installed when the app quits.
// 3. The old version again, with a server that cannot do differences: a full download, then
//    "Restart to update", which must leave the new version running.
// After 2 and 3 the installed app is started and says which version it is.
// deb: the app says there is an update but neither downloads nor installs it (update-feed.ts), and
// installing the new .deb by hand keeps everything.
//
// Both versions read LYDIE_UPDATE_URL, set when they are packaged: nothing at run time can change
// where an app gets its updates from.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  channelFileName,
  channelOf,
  parseAppUpdateConfig,
  parseVersion,
} from "../src/main/update-feed.ts";
import { databaseText, errorLines, readAsarFile, sleep, startApp } from "./packaged-app.ts";
import type { RunningApp } from "./packaged-app.ts";
import { startUpdateServer } from "./update-server.ts";

const PORT = 8765;
const root = join(import.meta.dirname, "..");
const builds = join(root, "dist", "update-test");
const oldVersion = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }
).version;
const newVersion = nextVersion(oldVersion);

// 2.0.0-alpha.3 → 2.0.0-alpha.4, 2.0.1 → 2.0.2: newer, and on the same channel.
function nextVersion(version: string): string {
  const next = version.replace(/(\d+)$/, (n) => String(Number(n) + 1));
  return next === version ? `${version}.1` : next;
}

function fail(message: string): never {
  throw new Error(message);
}

function check(ok: boolean, problem: string) {
  if (!ok) fail(problem);
}

function run(command: string, ...args: string[]): string {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { encoding: "utf8", cwd: root });
  if (result.status !== 0) {
    fail(
      `${command} failed (${result.status}): ${result.error ?? ""}${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

// Installing on the Windows arm64 runner has taken up to 9 minutes (under 20 s on x64).
const INSTALL_TIMEOUT_MS = 20 * 60_000;

async function waitFor(what: string, ok: () => boolean, timeoutMs = INSTALL_TIMEOUT_MS) {
  const started = Date.now();
  while (!ok()) {
    if (Date.now() - started > timeoutMs) fail(`timed out waiting: ${what}`);
    await sleep(2000);
  }
  console.log(`[update] ${what} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

function build() {
  // The targets by name: without them the config's own list, with both arches, wins over --<arch>.
  const targets = { win32: ["--win", "nsis"], linux: ["--linux", "AppImage", "deb"] }[
    process.platform as string
  ];
  if (!targets) fail("only Windows and Linux: an unsigned macOS build cannot update in place");
  for (const [name, version] of [
    ["old", oldVersion],
    ["new", newVersion],
  ] as const) {
    console.log(`Packaging the ${name} version, ${version}`);
    const result = spawnSync(
      process.execPath,
      [
        "x",
        "electron-builder",
        "--config",
        "electron-builder.config.ts",
        ...targets,
        `--${process.arch}`,
        "--publish",
        "never",
        `-c.extraMetadata.version=${version}`,
        `-c.directories.output=${join("dist", "update-test", name)}`,
      ],
      {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, LYDIE_UPDATE_URL: `http://127.0.0.1:${PORT}/` },
      },
    );
    if (result.status !== 0) fail(`packaging ${version} failed`);
  }
}

// The one file with this extension that a build made.
function artifact(which: "old" | "new", extension: string): string {
  const dir = join(builds, which);
  const names = readdirSync(dir).filter((name) => name.endsWith(extension));
  if (names.length !== 1) fail(`expected one ${extension} in ${dir}, found ${names.join(", ")}`);
  return join(dir, names[0]!);
}

const versionIn = (resources: string): string | null => {
  try {
    const text = readAsarFile(join(resources, "app.asar"), "package.json");
    return text ? (JSON.parse(text) as { version: string }).version : null;
  } catch {
    // Being replaced.
    return null;
  }
};

// How each target is installed and looked at.
type Target = {
  readonly installer: string;
  install(which: "old" | "new", round: number): void;
  executable(): string;
  // The installed version, read from the installed files (null while it is being replaced).
  installedVersion(): string | null;
  // The app's processes.
  running(): number[];
  // Installer processes still at work, described for the log.
  installing(): string[];
  // The app's own profile, or one for the test where the updated app inherits the environment.
  readonly userData: string;
  readonly env: Record<string, string>;
};

function nsis(): Target {
  const dir = join(process.env.LOCALAPPDATA!, "Programs", "Lydie");
  const powershell = (script: string) =>
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
    }).stdout.trim();
  // The installer starts the app through Explorer, without this process's environment: only the
  // default profile is the same before and after.
  return {
    installer: artifact("new", ".exe"),
    install: (which) => void run(artifact(which, ".exe"), "/S"),
    executable: () => join(dir, "Lydie.exe"),
    installedVersion: () => versionIn(join(dir, "resources")),
    running: () =>
      powershell(
        `Get-CimInstance Win32_Process | ? { $_.Path -and $_.Path.StartsWith('${dir}') } | % { $_.ProcessId }`,
      )
        .split(/\s+/)
        .filter(Boolean)
        .map(Number),
    // The installer, and the old version's uninstaller it runs from its temporary folder.
    installing: () =>
      powershell(
        "Get-CimInstance Win32_Process | ? { $_.Name -like 'Lydie-Setup*' -or $_.Name -like '*uninstaller*' } | % { \"$($_.ProcessId) $($_.CommandLine)\" }",
      )
        .split(/\r?\n/)
        .filter(Boolean),
    userData: join(process.env.APPDATA!, "Lydie"),
    env: {},
  };
}

// Processes whose executable has this name: an AppImage runs from its own mount point.
function linuxProcesses(): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return /\/lydie( \(deleted\))?$/.test(readlinkSync(`/proc/${pid}/exe`));
      } catch {
        return false;
      }
    })
    .map(Number);
}

function appImage(work: string): Target {
  const dir = join(work, "Applications");
  const file = () => {
    const names = existsSync(dir) ? readdirSync(dir) : [];
    return names.length === 1 ? join(dir, names[0]!) : null;
  };
  const same = (a: string, b: string) => readFileSync(a).equals(readFileSync(b));
  const userData = join(work, "profile");
  return {
    installer: artifact("new", ".AppImage"),
    // Round 1 keeps the name it was downloaded with, which has the version in it and changes with
    // an update; in round 2 the person has renamed it, and it keeps their name.
    install(which, round) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
      const source = artifact(which, ".AppImage");
      const path = join(dir, round === 1 ? basename(source) : "Lydie.AppImage");
      copyFileSync(source, path);
      chmodSync(path, 0o755);
    },
    executable: () => file() ?? fail(`expected one file in ${dir}: ${readdirSync(dir).join(", ")}`),
    installedVersion() {
      const path = file();
      if (!path) return null;
      if (same(path, artifact("old", ".AppImage"))) return oldVersion;
      return same(path, artifact("new", ".AppImage")) ? newVersion : null;
    },
    running: linuxProcesses,
    // It is done before the app has quit.
    installing: () => [],
    userData,
    env: { LYDIE_USER_DATA: userData },
  };
}

function deb(work: string): Target {
  const userData = join(work, "profile");
  return {
    installer: artifact("new", ".deb"),
    install: (which) =>
      void run("sudo", "apt-get", "install", "-y", "--allow-downgrades", artifact(which, ".deb")),
    executable: () => "/opt/Lydie/lydie",
    installedVersion: () => versionIn("/opt/Lydie/resources"),
    running: linuxProcesses,
    // It is done before the app has quit.
    installing: () => [],
    userData,
    env: { LYDIE_USER_DATA: userData },
  };
}

// electron-updater's cache: the downloaded update, and what a difference is made from.
function updaterCache(): string {
  const unpacked = readdirSync(join(builds, "old")).find((name) => name.endsWith("-unpacked"));
  const config = parseAppUpdateConfig(
    readFileSync(join(builds, "old", unpacked!, "resources", "app-update.yml"), "utf8"),
  );
  const base =
    process.platform === "win32"
      ? process.env.LOCALAPPDATA!
      : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, config.updaterCacheDirName!);
}

// What has used the CPU since the machine started: says why an install was slow.
function logBusiest() {
  if (process.platform !== "win32") return;
  const script =
    "Get-CimInstance Win32_Process | Sort-Object { $_.KernelModeTime + $_.UserModeTime } -Descending | " +
    "Select-Object -First 6 | % { '{0} {1:n0} s' -f $_.Name, (($_.KernelModeTime + $_.UserModeTime) / 1e7) }";
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
    },
  );
  console.log(`[update] busiest processes: ${result.stdout.trim().split(/\r?\n/).join(", ")}`);
}

// `quick` leaves out the full download and "Restart to update".
async function test(name: string, quick: boolean) {
  if (!process.env.CI) fail("this installs Lydie on the machine: run it in CI");
  // The long path: Windows runners' temp folder is an 8.3 short name.
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-update-")));
  const targets: Record<string, () => Target> = {
    nsis,
    appimage: () => appImage(work),
    deb: () => deb(work),
  };
  const target = targets[name]?.();
  if (!target) fail(`unknown target ${name}: nsis, appimage or deb`);

  const folder = join(work, "Notes");
  mkdirSync(folder);
  const oldNote = `oldversionnote${Date.now()}`;
  writeFileSync(join(folder, "Old.md"), `# Old\n\n${oldNote}\n`);

  const channel = channelOf(parseVersion(oldVersion)!);
  const server = await startUpdateServer({
    // The old version's files too: its blockmap is what a difference on Windows is made from.
    dirs: [join(builds, "new"), join(builds, "old")],
    port: PORT,
    installer: basename(target.installer),
  });
  const cache = updaterCache();
  const pending = join(cache, "pending");
  let app: RunningApp | null = null;

  // Runs the installed app until it has checked for updates (30 s after it starts) and quit.
  const runApp = async (then: "quit" | "restart", args: string[] = [], measure = false) => {
    server.reset();
    app = startApp(target.executable(), args, {
      ...target.env,
      LYDIE_MEASURE_UPDATE: then,
      ...(measure ? { LYDIE_MEASURE: "1" } : {}),
    });
    const code = await Promise.race([app.exited, sleep(300_000).then(() => "timeout" as const)]);
    if (code === "timeout") fail("the app did not quit within 5 minutes");
    const output = app.output();
    check(code === 0, `the app exited with code ${code}`);
    check(output.includes("[lydie] databases closed"), "the app did not close its databases");
    const line = /LYDIE_MEASURE_UPDATE (\{.*\})/.exec(output)?.[1];
    if (!line) fail("the app did not say how the check ended");
    const version = /\[lydie\] version (\S+) checks for updates/.exec(output)?.[1];
    return {
      output,
      version,
      state: JSON.parse(line) as { status: string; version?: string; installable?: boolean },
      requests: server.summary(),
    };
  };

  // The installed app is the new version, says so itself, and shows the folder the old one had
  // open (no --open-folder here) from the old one's database.
  const verifyNew = async (what: string) => {
    check(databaseText(target.userData).includes(oldNote), "the old version's database is gone");
    const result = await runApp("quit", [], true);
    check(result.version === newVersion, `the app says it is ${result.version}`);
    check(
      result.state.status === "not-available",
      `the new version's check: ${result.state.status}`,
    );
    const measured = /LYDIE_MEASURE (\{.*\})/.exec(result.output)?.[1];
    const shown = measured
      ? (JSON.parse(measured) as { workspaceReadyAt: number | null; firstRowAt: number | null })
      : null;
    check(!!shown?.workspaceReadyAt, "the new version did not open the workspace");
    check(!!shown?.firstRowAt, "the new version's sidebar shows no note");
    check(databaseText(target.userData).includes(oldNote), "the old note is not in the database");
    const errors = errorLines(result.output);
    check(errors.length === 0, `errors in the output:\n${errors.join("\n")}`);
    console.log(
      `[update] PROVEN ${name} (${what}): ${oldVersion} -> ${result.version}, as the installed app ` +
        "reports it; it opened the old version's folder",
    );
  };
  const settled = () =>
    target.installedVersion() === newVersion &&
    target.running().length === 0 &&
    target.installing().length === 0;

  try {
    console.log(`\n== ${name}: install ${oldVersion}, server has ${newVersion}`);
    const installing = Date.now();
    target.install("old", 1);
    console.log(`[update] installed in ${((Date.now() - installing) / 1000).toFixed(1)} s`);
    logBusiest();
    check(target.installedVersion() === oldVersion, `installed: ${target.installedVersion()}`);

    if (name === "deb") {
      const result = await runApp("quit", [`--open-folder=${folder}`]);
      check(result.version === oldVersion, `the app says it is ${result.version}`);
      check(
        result.state.status === "available" && result.state.version === newVersion,
        `the check ended ${JSON.stringify(result.state)}`,
      );
      check(result.state.installable === false, "a .deb must not say it can install an update");
      const channelFile = channelFileName(channel, "linux", process.arch);
      check(
        server.requests().every((request) => request.path === `/${channelFile}`),
        `a .deb only reads ${channelFile}, got ${JSON.stringify(result.requests)}`,
      );
      check(!/pkexec|sudo|dpkg/.test(result.output), "the app tried to install the .deb");
      check(target.installedVersion() === oldVersion, "the .deb was replaced");
      console.log(
        `[update] ${oldVersion} offers ${newVersion} and leaves installing to the person`,
      );
      target.install("new", 1);
      await verifyNew("new .deb installed by hand");
      return;
    }

    console.log(`\n== ${name}: damaged files are refused`);
    server.mode("damaged");
    const refused = await runApp("quit", [`--open-folder=${folder}`]);
    check(refused.version === oldVersion, `the app says it is ${refused.version}`);
    check(refused.state.status === "error", `the check ended ${JSON.stringify(refused.state)}`);
    check(/sha512 checksum mismatch/.test(refused.output), "no sha512 mismatch in the output");
    check(refused.requests.full > 0, "the damaged file was never downloaded in full");
    check(!/Auto install update on quit/.test(refused.output), "the app tried to install it");
    const left = existsSync(pending) ? readdirSync(pending) : [];
    check(left.length === 0, `the refused update is still in the cache: ${left.join(", ")}`);
    // Time for an installer that should not be running.
    await sleep(5000);
    check(target.installedVersion() === oldVersion, "a damaged update was installed");
    console.log(`[update] PROVEN ${name}: damaged update refused, still ${oldVersion}`);

    console.log(`\n== ${name}: downloaded as a difference, installed on quit`);
    server.mode("normal");
    const updated = await runApp("quit");
    check(updated.version === oldVersion, `the app says it is ${updated.version}`);
    check(updated.state.status === "downloaded", `the check: ${JSON.stringify(updated.state)}`);
    console.log(`[update] server: ${JSON.stringify(updated.requests)}`);
    check(updated.requests.ranges > 0, "no range requests: not a differential download");
    check(updated.requests.full === 0, "the whole file was downloaded too");
    check(updated.requests.bytes < updated.requests.size / 2, "more than half was downloaded");
    await waitFor(`the installed files are ${newVersion}`, settled);
    logBusiest();
    await verifyNew("differential download, installed on quit");
    if (quick) return;

    console.log(`\n== ${name}: full download, "Restart to update"`);
    target.install("old", 2);
    check(target.installedVersion() === oldVersion, `installed: ${target.installedVersion()}`);
    // What the first update left: the new version, ready to install without a download.
    rmSync(pending, { recursive: true, force: true });
    rmSync(join(cache, "current.blockmap"), { force: true });
    server.mode("no-ranges");
    const restarted = await runApp("restart");
    check(restarted.version === oldVersion, `the app says it is ${restarted.version}`);
    check(restarted.state.status === "downloaded", `the check: ${JSON.stringify(restarted.state)}`);
    console.log(`[update] server: ${JSON.stringify(restarted.requests)}`);
    check(restarted.requests.full === 1, "expected one full download");
    check(/fallback to full download/.test(restarted.output), "no fallback in the output");
    await waitFor(`the installed files are ${newVersion}`, () => {
      return target.installedVersion() === newVersion;
    });
    await waitFor("the new version is running", () => target.running().length > 0);
    // Not only started: it must stay open (a second instance would give up at once).
    await sleep(10_000);
    const pids = target.running();
    check(pids.length > 0, "the new version did not stay open");
    if (process.platform === "win32") {
      // Without /f: closes its window, as a person would.
      spawnSync("taskkill", ["/im", "Lydie.exe"]);
    } else {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // A child that went with its parent.
        }
      }
    }
    await waitFor("the new version quit", settled);
    await verifyNew("full download, restart to update");
  } catch (error) {
    console.error(`::error::Update test (${name}) failed: ${(error as Error).message}`);
    console.error(`--- requests ---\n${JSON.stringify(server.requests().slice(-40), null, 1)}`);
    console.error(`installed: ${target.installedVersion()}, running: ${target.running().join()}`);
    console.error(`installers: ${target.installing().join("\n") || "none"}`);
    (app as RunningApp | null)?.kill();
    process.exitCode = 1;
  } finally {
    server.close();
  }
}

const [command, argument, option] = process.argv.slice(2);
if (command === "build") build();
else if (command === "run" && argument) {
  await test(argument, option === "--quick");
  // A detached installer or a left-over process must not keep the job waiting.
  process.exit(process.exitCode ?? 0);
} else {
  console.error("usage: bun scripts/update-test.ts build | run <nsis|appimage|deb> [--quick]");
  process.exit(2);
}
