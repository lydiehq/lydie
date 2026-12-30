// bun check-shipped.ts <app-release.apk>: whether a build is fit to ship, as apps/ios/check-shipped.ts asks of the iPhone's.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

const given = process.argv[2];
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
if (!given || !(await Bun.file(given).exists())) {
  console.error("bun check-shipped.ts <app-release.apk>");
  process.exit(2);
}
const SCRIPTS = ["core.hbc", "editor-hosted.hbc", "editor-local.hbc", "globals.hbc"];
const ABIS = ["arm64-v8a", "x86_64"];
const PERMISSIONS = [
  "android.permission.INTERNET",
  // AndroidX makes it for itself, so that other apps cannot send what it listens for.
  "co.lydie.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
];
// Where a build machine keeps its files.
const MACHINE =
  /(?:\/Users\/|-Users-|(?<![\w.-])\/(?:home|root)\/|\/private\/tmp\/|\/var\/folders\/)[\w.@+/-]*/g;

const wrong: string[] = [];
const expect = (ok: boolean, why: string) => void (ok || wrong.push(why));

const release = /\n {4}Release:\n((?: {6}.*\n)+)/.exec(
  readFileSync(join(import.meta.dir, "../ios/project.yml"), "utf8"),
)![1]!;
const addresses = ["LYDIE_API_URL", "LYDIE_WEB_URL"].map(
  (name) => new RegExp(`${name}: (\\S+)`).exec(release)![1]!,
);

const tools = join(sdk, "build-tools", readdirSync(join(sdk, "build-tools")).sort().at(-1)!);
const badging = await $`${join(tools, "aapt2")} dump badging ${given}`.text();
const manifest =
  await $`${join(tools, "aapt2")} dump xmltree --file AndroidManifest.xml ${given}`.text();
expect(badging.includes("package: name='co.lydie.app' "), "it is not co.lydie.app");
expect(!badging.includes("application-debuggable"), "it can be debugged");
const permissions = [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]!);
expect(
  permissions.every((p) => PERMISSIONS.includes(p)),
  `it asks for ${permissions.join(", ")}`,
);
expect(/allowBackup\(0x[0-9a-f]+\)=false/.test(manifest), "it lets the system back it up");
expect(
  !/networkSecurityConfig|usesCleartextTraffic\(0x[0-9a-f]+\)=true/.test(manifest),
  "it may connect without TLS",
);

// Read where they are: the names of resources can differ by case alone, which a Mac cannot unpack.
const files = (await $`unzip -Z1 ${given}`.text()).split("\n").filter(Boolean);
const inside = (start: string) => files.filter((path) => path.startsWith(start)).sort();
const scripts = inside("assets/")
  .map((path) => path.slice("assets/".length))
  .filter((path) => /\.(hbc|js|map|ts)$/.test(path));
expect(scripts.join() === SCRIPTS.join(), `its scripts are ${scripts.join(", ")}`);
const abis = [...new Set(inside("lib/").map((path) => path.split("/")[1]!))];
expect(abis.join() === ABIS.join(), `it is for ${abis.join(", ")}`);
let code = "";
for (const path of files) {
  const text = Buffer.from(await $`unzip -p ${given} ${path}`.quiet().arrayBuffer()).toString(
    "latin1",
  );
  if (path.endsWith(".dex")) code += text;
  const found = [...new Set(text.match(MACHINE))];
  expect(
    found.length === 0,
    `${path} has ${found.length} paths of the build machine, as ${found[0]}`,
  );
}
for (const address of addresses) {
  expect(address.startsWith("https://"), `${address} has no TLS`);
  expect(code.includes(address), `it does not have ${address}`);
}
expect(!code.includes("http://localhost:"), "it has the address of a server on a computer");

if (wrong.length > 0) {
  console.error(`Not fit to ship:\n  ${wrong.join("\n  ")}`);
  process.exit(1);
}
console.log("Fit to ship.");
