// Builds native/trackpad.mm into native/build/trackpad.node: a universal (arm64 + x64) Node-API
// addon, compiled with Xcode's clang (no node-gyp), and native/ocr.swift into
// native/build/lydie-ocr (below). macOS only; elsewhere it does nothing.
// `--optional` (development) warns instead of failing, so the app starts without swipe gestures.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const optional = process.argv.includes("--optional");
const desktopDir = resolve(import.meta.dirname, "..");

if (process.platform !== "darwin") process.exit(0);

const headers = (createRequire(import.meta.url)("node-api-headers") as { include_dir: string })
  .include_dir;
const outDir = join(desktopDir, "native", "build");
mkdirSync(outDir, { recursive: true });

const result = spawnSync(
  "xcrun",
  [
    "clang++",
    "-std=c++20",
    "-fobjc-arc",
    "-O2",
    "-bundle",
    // Node-API symbols resolve against Electron at load time.
    "-undefined",
    "dynamic_lookup",
    "-arch",
    "arm64",
    "-arch",
    "x86_64",
    "-mmacosx-version-min=12.0",
    "-DNODE_GYP_MODULE_NAME=trackpad",
    "-DNAPI_VERSION=8",
    `-I${headers}`,
    "-framework",
    "AppKit",
    join(desktopDir, "native", "trackpad.mm"),
    "-o",
    join(outDir, "trackpad.node"),
  ],
  { stdio: "inherit" },
);

if (result.status !== 0) {
  const message = "[desktop] could not build native/trackpad.mm (needs Xcode command line tools)";
  if (!optional) {
    console.error(message);
    process.exit(1);
  }
  console.warn(`${message}; starting without two-finger swipe navigation`);
}

// native/ocr.swift into native/build/lydie-ocr: the text recognition helper (Vision), a
// universal command-line tool. It starts on macOS 13 and says there that it cannot recognise
// (the API is macOS 15's).
const slices = ["arm64", "x86_64"].map((arch) => {
  const out = join(outDir, `lydie-ocr-${arch}`);
  const built = spawnSync(
    "xcrun",
    [
      "swiftc",
      "-O",
      "-parse-as-library",
      "-target",
      `${arch}-apple-macos13.0`,
      join(desktopDir, "native", "ocr.swift"),
      "-o",
      out,
    ],
    { stdio: "inherit" },
  );
  return built.status === 0 ? out : null;
});
const helper = join(outDir, "lydie-ocr");
const merged =
  slices.every((slice) => slice !== null) &&
  spawnSync("xcrun", ["lipo", "-create", ...(slices as string[]), "-output", helper], {
    stdio: "inherit",
  }).status === 0;
for (const slice of slices) if (slice) rmSync(slice, { force: true });
if (!merged) {
  const message = "[desktop] could not build native/ocr.swift (needs Xcode)";
  if (!optional) {
    console.error(message);
    process.exit(1);
  }
  rmSync(helper, { force: true });
  console.warn(`${message}; starting without text recognition in images`);
}
