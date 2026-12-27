// Checks a packaged release in dist/ and copies what gets uploaded into dist/release/. One platform
// per run (the release workflow packages each OS on its own runner):
//
// - every platform: exactly the version's own channel files (`channelFileName`: alpha-mac.yml;
//   alpha.yml; alpha-linux.yml and alpha-linux-arm64.yml), carrying this version and listing each
//   arch's update file with the right size and sha512; every file a channel file lists is
//   uploaded; app-update.yml in each packaged app names the feed and the channel; each app keeps
//   only its own platform's and arch's native binaries (scripts/after-pack.ts) and has the web
//   clipper's relay (clipper-host/);
// - mac: a dmg and a zip per arch, the zip with its blockmap, named "-unsigned" unless --signed;
//   `lydie.signed` in each app's package.json, which decides whether the updater installs; the code
//   signature (valid for every build; with --signed also Developer ID, Gatekeeper and a stapled
//   notarisation ticket, on the app and on the dmg);
// - win: an NSIS installer per arch with a blockmap of its bytes, named "-unsigned" unless
//   --signed; the publisher in app-update.yml only with --signed, and then (on Windows) a valid,
//   timestamped Authenticode signature by that publisher on each installer and each Lydie.exe;
// - linux: an AppImage and a .deb per arch; the .deb's desktop entry (lydie.desktop: Exec,
//   the lydie:// handler, StartupWMClass, category, the New Window action) and icons.
//
// bun scripts/check-release.ts [--platform mac|win|linux] [--arch arm64,x64] [--signed]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

import {
  channelFileName,
  channelOf,
  parseAppUpdateConfig,
  parseVersion,
} from "../src/main/update-feed.ts";
import { readAsarFile } from "./packaged-app.ts";

const PLATFORMS = { mac: "darwin", win: "win32", linux: "linux" } as const;
type Platform = keyof typeof PLATFORMS;
const hostPlatform = (Object.keys(PLATFORMS) as Platform[]).find(
  (key) => PLATFORMS[key] === process.platform,
);

const { values } = parseArgs({
  options: {
    platform: { type: "string", default: hostPlatform },
    arch: { type: "string", default: "arm64,x64" },
    signed: { type: "boolean" },
  },
});
const platform = values.platform as Platform;
if (!(platform in PLATFORMS)) throw new Error(`--platform must be mac, win or linux`);
const nodePlatform = PLATFORMS[platform];
const arches = (values.arch ?? "").split(",").filter(Boolean);
const signed = values.signed ?? false;

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
};
const parsed = parseVersion(version);
if (!parsed) throw new Error(`package.json version is not semver: ${version}`);
const channel = channelOf(parsed);
// Linux packages are never signed, so their names carry no suffix.
const suffix = signed || platform === "linux" ? "" : "-unsigned";

const problems: string[] = [];
const check = (ok: boolean, problem: string) => {
  if (!ok) problems.push(problem);
};
const upload = new Set<string>();
const run = (command: string, ...args: string[]) => {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim() };
};

// Channel files: exactly this version's, one per platform (and per arch on Linux).
type FeedFile = { url: string; sha512: string; size: number };
type Feed = { version?: string; files?: FeedFile[] };
const expectedChannelFiles = [
  ...new Set(arches.map((arch) => channelFileName(channel, nodePlatform, arch))),
].sort();
// electron-builder also writes builder-debug.yml; channel files are the other .yml files.
const channelFiles = readdirSync(dist)
  .filter((name) => name.endsWith(".yml") && name !== "builder-debug.yml")
  .sort();
check(
  channelFiles.join() === expectedChannelFiles.join(),
  `expected the channel files ${expectedChannelFiles.join(", ")} in dist/, found: ${channelFiles.join(", ") || "none"}`,
);
const feeds = new Map<string, Feed>();
for (const name of expectedChannelFiles) {
  if (!existsSync(join(dist, name))) continue;
  const feed = Bun.YAML.parse(readFileSync(join(dist, name), "utf8")) as Feed;
  feeds.set(name, feed);
  upload.add(name);
  check(feed.version === version, `${name} has version ${feed.version}, not ${version}`);
  // Everything the updater may download must be in the release, with the listed size and hash.
  for (const file of feed.files ?? []) {
    const path = join(dist, file.url);
    if (!existsSync(path)) {
      problems.push(`${name} lists ${file.url}, which is not in dist/`);
      continue;
    }
    upload.add(file.url);
    const bytes = readFileSync(path);
    check(file.size === bytes.length, `${file.url}: size in ${name} does not match`);
    const sha512 = createHash("sha512").update(bytes).digest("base64");
    check(file.sha512 === sha512, `${file.url}: sha512 in ${name} does not match`);
  }
}

// Release files of one arch: present, uploaded, and (`updateFile`) in the arch's channel file.
function expectFiles(arch: string, names: string[], updateFile: string) {
  for (const name of names) {
    const present = existsSync(join(dist, name));
    check(present, `missing dist/${name}`);
    if (present) upload.add(name);
  }
  const feedName = channelFileName(channel, nodePlatform, arch);
  const listed = feeds.get(feedName)?.files?.some((file) => file.url === updateFile);
  check(!!listed, `${feedName} does not list ${updateFile}`);
}

// The packaged app's Resources folder, or null when it is missing.
function resourcesOf(arch: string): string | null {
  const dir =
    platform === "mac"
      ? join(dist, arch === "x64" ? "mac" : `mac-${arch}`, "Lydie.app", "Contents", "Resources")
      : join(dist, `${platform}${arch === "x64" ? "" : `-${arch}`}-unpacked`, "resources");
  if (existsSync(dir)) return dir;
  problems.push(`${arch}: missing the packaged app (${dir})`);
  return null;
}

function checkUpdateConfig(arch: string, resources: string) {
  const updateYml = join(resources, "app-update.yml");
  if (!existsSync(updateYml)) {
    problems.push(`${arch}: no app-update.yml, the updater would be disabled`);
    return;
  }
  const config = parseAppUpdateConfig(readFileSync(updateYml, "utf8"));
  const target =
    config.provider === "github" ? `github ${config.owner}/${config.repo}` : config.url;
  const expected = process.env.LYDIE_UPDATE_URL
    ? process.env.LYDIE_UPDATE_URL
    : `github ${process.env.LYDIE_UPDATE_REPO || process.env.GITHUB_REPOSITORY || "lydiehq/lydie"}`;
  check(target === expected, `${arch}: app-update.yml points at ${target}, not ${expected}`);
  check(
    config.channel === channel,
    `${arch}: app-update.yml has channel ${config.channel}, not ${channel}`,
  );
}

// On macOS the updater installs in place only when the packaged package.json says the build is
// signed (updateMethod): a signed build saying otherwise would never update itself.
function checkSignedMark(arch: string, resources: string) {
  const packaged = readAsarFile(join(resources, "app.asar"), "package.json");
  const marked = packaged
    ? (JSON.parse(packaged) as { lydie?: { signed?: boolean } }).lydie?.signed
    : undefined;
  check(marked === signed, `${arch}: package.json has lydie.signed ${marked}, expected ${signed}`);
}

// after-pack.ts leaves each app only its own native binaries; check it against what is there.
function checkNativeBinaries(arch: string, resources: string) {
  const modules = join(resources, "app.asar.unpacked", "node_modules");
  const list = (dir: string) =>
    existsSync(join(modules, dir)) ? readdirSync(join(modules, dir)) : [];
  const describe = (names: string[]) => names.join(", ") || "none";

  const prebuilds = list("better-sqlite3/prebuilds");
  const own = `${nodePlatform}-${arch}.node`;
  const allowed = new Set([own, ...(platform === "linux" ? [`linuxmusl-${arch}.node`] : [])]);
  check(prebuilds.includes(own), `${arch}: better-sqlite3 has no ${own}`);
  check(
    prebuilds.every((name) => allowed.has(name)),
    `${arch}: better-sqlite3 prebuilds of other platforms: ${describe(prebuilds)}`,
  );

  const psArch = arch === "arm64" ? "aarch64" : arch;
  const extension = {
    mac: `libpowersync_${psArch}.macos.dylib`,
    win: `powersync_${psArch}.dll`,
    linux: `libpowersync_${psArch}.linux.so`,
  }[platform];
  const extensions = list("@powersync/node/lib").filter((name) => /\.(dylib|so|dll)$/.test(name));
  check(
    extensions.join() === extension,
    `${arch}: expected only PowerSync's ${extension}, found: ${describe(extensions)}`,
  );

  const watchers = list("@parcel").filter((name) => name.startsWith("watcher-"));
  const ownWatcher = (name: string) =>
    name === `watcher-${nodePlatform}-${arch}` ||
    name.startsWith(`watcher-${nodePlatform}-${arch}-`);
  check(
    watchers.length > 0 && watchers.every(ownWatcher),
    `${arch}: expected only @parcel/watcher-${nodePlatform}-${arch}*, found: ${describe(watchers)}`,
  );
}

// What the updater checks an update's signature against (electron-updater's publisherName).
function winPublisherOf(arch: string, resources: string): string | undefined {
  const updateYml = join(resources, "app-update.yml");
  if (!existsSync(updateYml)) return undefined;
  const { publisherName } = Bun.YAML.parse(readFileSync(updateYml, "utf8")) as {
    publisherName?: string[];
  };
  if (signed) {
    check(!!publisherName?.[0], `${arch}: app-update.yml names no publisher`);
  } else {
    check(!publisherName, `${arch}: an unsigned build names a publisher, so it would never update`);
  }
  return publisherName?.[0];
}

function checkBlockmap(file: string) {
  const path = join(dist, file);
  if (!existsSync(path) || !existsSync(`${path}.blockmap`)) return;
  const blockmap = JSON.parse(gunzipSync(readFileSync(`${path}.blockmap`)).toString()) as {
    files?: { sizes?: number[] }[];
  };
  const size = (blockmap.files?.[0]?.sizes ?? []).reduce((sum, block) => sum + block, 0);
  check(size === readFileSync(path).length, `${file}.blockmap does not describe ${file}`);
}

function checkAuthenticode(path: string, publisher: string | undefined) {
  const script =
    `Get-AuthenticodeSignature -LiteralPath '${path.replaceAll("'", "''")}' | ForEach-Object { ` +
    `[pscustomobject]@{ Status = [string]$_.Status; Subject = $_.SignerCertificate.Subject; ` +
    `Timestamped = $null -ne $_.TimeStamperCertificate } } | ConvertTo-Json`;
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    problems.push(`${path}: Get-AuthenticodeSignature failed: ${result.stderr}`);
    return;
  }
  const signature = JSON.parse(result.stdout) as {
    Status: string;
    Subject: string | null;
    Timestamped: boolean;
  };
  check(signature.Status === "Valid", `${path}: signature is ${signature.Status}`);
  check(
    !!publisher && (signature.Subject ?? "").split(/,\s*/).includes(`CN=${publisher}`),
    `${path}: signed by ${signature.Subject}, not ${publisher}`,
  );
  check(signature.Timestamped, `${path}: the signature has no timestamp`);
}

function checkMacSignature(arch: string) {
  const app = join(dist, arch === "x64" ? "mac" : `mac-${arch}`, "Lydie.app");
  const verify = run("codesign", "--verify", "--deep", "--strict", app);
  check(verify.ok, `${arch}: codesign --verify failed: ${verify.output}`);
  const details = run("codesign", "-dvv", app).output;
  if (signed) {
    check(
      /Authority=Developer ID Application/.test(details),
      `${arch}: not signed with a Developer ID certificate`,
    );
    check(/flags=.*runtime/.test(details), `${arch}: hardened runtime is off`);
    const gatekeeper = run("spctl", "--assess", "--type", "execute", "-vv", app);
    check(gatekeeper.ok, `${arch}: Gatekeeper rejects the app: ${gatekeeper.output}`);
    const stapled = run("xcrun", "stapler", "validate", app);
    check(stapled.ok, `${arch}: no notarisation ticket stapled: ${stapled.output}`);
  } else {
    check(/Signature=adhoc/.test(details), `${arch}: expected an ad-hoc signature`);
  }
}

// What Gatekeeper says when the downloaded dmg is opened.
function checkDmgSignature(dmg: string) {
  const path = join(dist, dmg);
  if (!existsSync(path)) return;
  const assessed = run(
    "spctl",
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "-vv",
    path,
  );
  check(assessed.ok, `${dmg}: Gatekeeper rejects it: ${assessed.output}`);
  check(
    /Notarized Developer ID/.test(assessed.output),
    `${dmg}: not notarised: ${assessed.output}`,
  );
  const stapled = run("xcrun", "stapler", "validate", path);
  check(stapled.ok, `${dmg}: no notarisation ticket stapled: ${stapled.output}`);
}

// The .deb's desktop entry and icons (the AppImage's come from the same generator).
function checkDebContents(arch: string, deb: string) {
  if (!existsSync(join(dist, deb))) return;
  const out = mkdtempSync(join(tmpdir(), "lydie-deb-"));
  try {
    const extracted = run("dpkg-deb", "-x", join(dist, deb), out);
    if (!extracted.ok) {
      problems.push(`${deb}: dpkg-deb -x failed: ${extracted.output}`);
      return;
    }
    check(existsSync(join(out, "opt", "Lydie", "lydie")), `${deb}: no /opt/Lydie/lydie`);
    const entryPath = join(out, "usr", "share", "applications", "lydie.desktop");
    if (!existsSync(entryPath)) {
      problems.push(`${deb}: no /usr/share/applications/lydie.desktop`);
      return;
    }
    const entry = readFileSync(entryPath, "utf8");
    for (const line of [
      "Name=Lydie",
      "Exec=/opt/Lydie/lydie %U",
      "Icon=lydie",
      "StartupWMClass=lydie",
      "Categories=Office;",
      "Actions=new-window;",
      "[Desktop Action new-window]",
      "Exec=/opt/Lydie/lydie --new-window",
    ]) {
      check(entry.split("\n").includes(line), `${deb}: lydie.desktop has no "${line}"`);
    }
    check(
      /^MimeType=.*x-scheme-handler\/lydie;/m.test(entry),
      `${deb}: lydie.desktop does not handle lydie:// links`,
    );
    const hicolor = join(out, "usr", "share", "icons", "hicolor");
    const sizes = existsSync(hicolor)
      ? readdirSync(hicolor).filter((size) => existsSync(join(hicolor, size, "apps", "lydie.png")))
      : [];
    check(
      ["256x256", "512x512"].every((size) => sizes.includes(size)),
      `${deb}: icons missing, found sizes: ${sizes.join(", ") || "none"}`,
    );
    const info = run("dpkg-deb", "--field", join(dist, deb), "Package", "Architecture");
    const debArch = arch === "x64" ? "amd64" : arch;
    check(
      info.output.includes("Package: lydie") && info.output.includes(`Architecture: ${debArch}`),
      `${deb}: unexpected control fields: ${info.output}`,
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

for (const arch of arches) {
  if (platform === "mac") {
    const zip = `Lydie-${version}-${arch}-mac${suffix}.zip`;
    const dmg = `Lydie-${version}-${arch}${suffix}.dmg`;
    expectFiles(arch, [zip, `${zip}.blockmap`, dmg], zip);
    if (signed) checkDmgSignature(dmg);
  } else if (platform === "win") {
    const setup = `Lydie-Setup-${version}-${arch}${suffix}.exe`;
    expectFiles(arch, [setup, `${setup}.blockmap`], setup);
    // electron-updater picks the installer whose name contains its arch.
    check(setup.includes(arch), `${setup}: the name must contain ${arch}`);
    checkBlockmap(setup);
  } else {
    const appImage = `Lydie-${version}-${arch === "x64" ? "x86_64" : arch}.AppImage`;
    const deb = `Lydie-${version}-${arch === "x64" ? "amd64" : arch}.deb`;
    expectFiles(arch, [appImage, deb], appImage);
    // Blockmaps for differential downloads, where electron-builder writes them.
    for (const name of [`${appImage}.blockmap`, `${deb}.blockmap`]) {
      if (existsSync(join(dist, name))) upload.add(name);
    }
    if (process.platform === "linux") checkDebContents(arch, deb);
  }

  const resources = resourcesOf(arch);
  if (!resources) continue;
  checkUpdateConfig(arch, resources);
  checkNativeBinaries(arch, resources);
  const relay = platform === "win" ? "lydie-clipper-host.exe" : "lydie-clipper-host";
  check(
    existsSync(join(resources, "clipper-host", relay)),
    `${arch}: no clipper-host/${relay} (the web clipper's relay, scripts/build-native.ts)`,
  );
  if (platform === "mac") {
    checkSignedMark(arch, resources);
    checkMacSignature(arch);
  }
  if (platform === "win") {
    const publisher = winPublisherOf(arch, resources);
    if (signed && process.platform === "win32") {
      checkAuthenticode(join(dist, `Lydie-Setup-${version}-${arch}${suffix}.exe`), publisher);
      checkAuthenticode(join(resources, "..", "Lydie.exe"), publisher);
    }
  }
}

if (problems.length > 0) {
  console.error(`Release check failed for ${version} (${channel}, ${platform}):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

const out = join(dist, "release");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
const names = [...upload].sort();
for (const name of names) copyFileSync(join(dist, name), join(out, name));
const signing = platform === "linux" ? "" : signed ? ", signed" : ", unsigned";
console.log(`Lydie ${version}, channel ${channel}, ${platform}${signing}:`);
for (const name of names) console.log(`  dist/release/${name}`);
