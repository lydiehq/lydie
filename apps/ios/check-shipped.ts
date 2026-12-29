// bun check-shipped.ts <Lydie.app or Lydie.xcarchive>: whether a build is fit to ship. After `./ship.sh archive`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

import { $ } from "bun";

type Plist = Record<string, unknown>;
const ID = "co.lydie.app";
const GROUPS = { "com.apple.security.application-groups": [`group.${ID}`] };
// The rest of what a part may do is refused: a keychain group most of all, with which an update would
// find nobody signed in.
const PARTS: { path: string; id: string; rights: Plist }[] = [
  {
    path: "",
    id: ID,
    rights: {
      ...GROUPS,
      "aps-environment": "production",
      "com.apple.developer.applesignin": ["Default"],
    },
  },
  { path: "PlugIns/LydieShare.appex", id: `${ID}.share`, rights: GROUPS },
  { path: "PlugIns/LydieWidget.appex", id: `${ID}.widget`, rights: GROUPS },
];
// What Apple's signing adds at the export.
const ADDED = new Set([
  "application-identifier",
  "com.apple.developer.team-identifier",
  "beta-reports-active",
]);
const SCRIPTS = ["core.js", "editor-hosted.js", "editor-local.js", "globals.js"];
// Words of Harness/, a file each. Of 16 bytes or more: Swift keeps shorter ones in its instructions.
const HARNESS = [
  "the test ran to its end",
  "cores ended with work under way",
  "the screen did not say ",
  "toFirstRowsDrawnMs",
];
// Every reason the app needs: files of its own (Files.swift, SQLite's `stat`).
const REASONS: Record<string, string> = {
  NSPrivacyAccessedAPICategoryFileTimestamp: "C617.1",
};

// Where a build machine keeps its files. The one with dashes: a folder named after the path of another.
const MACHINE =
  /(?:\/Users\/|-Users-|\/home\/|\/root\/|\/private\/tmp\/|\/var\/folders\/|\/Volumes\/|\/opt\/homebrew\/)[\w.@+/-]*/g;

const given = process.argv[2];
if (!given || !existsSync(given)) {
  console.error("bun check-shipped.ts <Lydie.app or Lydie.xcarchive>");
  process.exit(2);
}
const isArchive = given.replace(/\/+$/, "").endsWith(".xcarchive");
const app = isArchive ? join(given, "Products/Applications/Lydie.app") : given;

const wrong: string[] = [];
const expect = (ok: boolean, why: string) => void (ok || wrong.push(why));
const plist = async (path: string): Promise<Plist | null> => {
  const read = await $`plutil -convert json -o - ${path}`.nothrow().quiet();
  return read.exitCode === 0 ? (read.json() as Plist) : null;
};

const privacy = await plist(join(app, "PrivacyInfo.xcprivacy"));
expect(privacy !== null, "there is no readable PrivacyInfo.xcprivacy");
const declared = (privacy?.NSPrivacyAccessedAPITypes ?? []) as {
  NSPrivacyAccessedAPIType: string;
  NSPrivacyAccessedAPITypeReasons: string[];
}[];
for (const [type, reason] of Object.entries(REASONS)) {
  const found = declared.find((each) => each.NSPrivacyAccessedAPIType === type);
  expect(
    privacy === null || found?.NSPrivacyAccessedAPITypeReasons.includes(reason) === true,
    `PrivacyInfo.xcprivacy does not say ${type} ${reason}`,
  );
}

const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) =>
    statSync(join(folder, path)).isFile(),
  );
const files = filesIn(app);
const scripts = files.filter((path) => extname(path) === ".js").sort();
expect(
  scripts.join() === SCRIPTS.join(),
  `its scripts are ${scripts.join(", ") || "none"}, not ${SCRIPTS.join(", ")}`,
);
for (const path of files)
  expect(!/\.(map|ts|tsx|swift)$|\.xctest\//.test(path), `${path} is not for shipping`);
for (const path of scripts)
  expect(!readFileSync(join(app, path)).includes("sourceMappingURL="), `${path} has a source map`);

// The symbols go to Apple with the upload.
const symbols = isArchive ? join(given, "dSYMs") : "";
for (const folder of [app, ...(existsSync(symbols) ? [symbols] : [])])
  for (const path of filesIn(folder)) {
    const text = readFileSync(join(folder, path)).toString("latin1");
    const found = [...new Set(text.match(MACHINE))];
    if (found.length === 0 && text.includes(homedir())) found.push(homedir());
    expect(
      found.length === 0,
      `${path} has ${found.length} paths of the build machine, as ${found[0]}`,
    );
  }

const main = await plist(join(app, "Info.plist"));
const version = (info: Plist | null) =>
  `${String(info?.CFBundleShortVersionString)} (${String(info?.CFBundleVersion)})`;
expect(main?.NSAppTransportSecurity === undefined, "it allows connections without TLS");
for (const key of ["LydieAPI", "LydieWeb"])
  expect(String(main?.[key]).startsWith("https://"), `${key} is ${String(main?.[key])}`);

for (const { path, id, rights } of PARTS) {
  const part = join(app, path);
  const name = basename(part);
  const info = await plist(join(part, "Info.plist"));
  if (!info) {
    wrong.push(`${name} is not there`);
    continue;
  }
  expect(info.CFBundleIdentifier === id, `${name} is ${String(info.CFBundleIdentifier)}`);
  expect(version(info) === version(main), `${name} is version ${version(info)}`);

  const binary = readFileSync(join(part, String(info.CFBundleExecutable)));
  for (const word of HARNESS) expect(!binary.includes(word), `${name} has the harness ("${word}")`);

  const signed = await $`codesign -d --entitlements - --xml ${part}`.nothrow().quiet();
  if (signed.exitCode !== 0 || signed.stdout.length === 0) {
    wrong.push(`${name} is signed without entitlements`);
    continue;
  }
  const has = (await $`plutil -convert json -o - - < ${signed.stdout}`.json()) as Plist;
  for (const [key, value] of Object.entries(rights))
    expect(Bun.deepEquals(has[key], value), `${name}: ${key} is ${JSON.stringify(has[key])}`);
  for (const [key, value] of Object.entries(has)) {
    const isKnown =
      key in rights || ADDED.has(key) || (key === "get-task-allow" && value === false);
    expect(isKnown, `${name} may also ${key} ${JSON.stringify(value)}`);
  }
}

for (const why of wrong) console.log(`FAIL  ${why}`);
if (wrong.length === 0) console.log(`pass  ${basename(app)} ${version(main)} is fit to ship`);
process.exit(wrong.length === 0 ? 0 : 1);
