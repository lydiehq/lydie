// bun internal.ts <app-release-unsigned.apk> <signed.apk>: signs a build to be installed over USB, with a key made for only that
// (README.md, "A build for one's own phone"). Its password goes from the keychain to the tool and is written nowhere.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { $ } from "bun";

const [unsigned, signed] = process.argv.slice(2);
if (!unsigned || !signed) {
  console.error("bun internal.ts <app-release-unsigned.apk> <signed.apk>");
  process.exit(2);
}
const key = join(homedir(), "Library/Application Support/lydie-android/internal.jks");
const password =
  await $`security find-generic-password -a internal.jks -s ${"Lydie Android internal key"} -w`.text();
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const tools = join(sdk, "build-tools", readdirSync(join(sdk, "build-tools")).sort().at(-1)!);

const badging = await $`${join(tools, "aapt2")} dump badging ${unsigned}`.text();
if (!/versionName='[^']*\+internal'/.test(badging))
  throw new Error("It does not call itself internal: build it with -Plydie.internal");
mkdirSync(dirname(signed), { recursive: true });
const aligned = `${signed}.aligned`;
await $`${join(tools, "zipalign")} -f -P 16 4 ${unsigned} ${aligned}`;
await $`${join(tools, "apksigner")} sign --ks ${key} --ks-key-alias internal --ks-pass env:LYDIE_KEY --v4-signing-enabled false --out ${signed} ${aligned}`.env(
  { ...process.env, LYDIE_KEY: password.trim() },
);
rmSync(aligned);
console.log(await $`${join(tools, "apksigner")} verify --print-certs ${signed}`.text());
await $`bun ${join(import.meta.dir, "check-shipped.ts")} ${signed}`;
