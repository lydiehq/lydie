// Builds the native parts:
// - native/trackpad.mm into native/build/trackpad.node: a universal (arm64 + x64) Node-API addon,
//   compiled with Xcode's clang (no node-gyp). macOS only. `--optional` (development) warns
//   instead of failing, so the app starts without swipe gestures.
// - native/clipper-host.c, the web clipper's relay, into
//   native/build/clipper-host/<platform>-<arch>/: universal on macOS (copied to both arches); on
//   Linux and Windows for every arch a C compiler is found for (`cc`, `<triple>-gcc`, `clang`).
//   A missing compiler fails the build for the arches in LYDIE_RELAY_ARCHS ("x64,arm64"; in CI
//   this machine's when unset) and only warns for others: that app shows no folders to the clipper.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const optional = process.argv.includes("--optional");
const desktopDir = resolve(import.meta.dirname, "..");

buildClipperHost();
if (process.platform !== "darwin") process.exit();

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

function buildClipperHost() {
  const source = join(desktopDir, "native", "clipper-host.c");
  const outRoot = join(desktopDir, "native", "build", "clipper-host");
  const name = process.platform === "win32" ? "lydie-clipper-host.exe" : "lydie-clipper-host";
  const outFor = (arch: string) => {
    const dir = join(outRoot, `${process.platform}-${arch}`);
    mkdirSync(dir, { recursive: true });
    return join(dir, name);
  };
  const compile = (command: string, args: string[]) =>
    spawnSync(command, args, { stdio: "inherit" }).status === 0;
  const required = (
    process.env.LYDIE_RELAY_ARCHS ?? (process.env.CI && !optional ? process.arch : "")
  ).split(",");
  const missing = (arch: string, compilers: string[]) => {
    const message = `could not build the clipper relay for ${process.platform}-${arch} with ${compilers.join(" or ")}`;
    if (!required.includes(arch)) return console.warn(`[desktop] ${message}`);
    console.error(process.env.GITHUB_ACTIONS ? `::error::${message}` : `[desktop] ${message}`);
    process.exitCode = 1;
  };

  if (process.platform === "darwin") {
    const universal = outFor("arm64");
    const flags = ["-std=c11", "-O2", "-Wall", "-mmacosx-version-min=11.0"];
    const archs = ["-arch", "arm64", "-arch", "x86_64"];
    if (!compile("xcrun", ["clang", ...flags, ...archs, source, "-o", universal])) {
      console.error("[desktop] could not build native/clipper-host.c");
      if (!optional) process.exit(1);
      return;
    }
    copyFileSync(universal, outFor("x64"));
    return;
  }
  const hostArch = process.arch;
  if (process.platform === "linux") {
    const triples: Record<string, string> = { x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu" };
    for (const arch of ["x64", "arm64"]) {
      const compilers = arch === hostArch ? ["cc", "gcc", "clang"] : [`${triples[arch]}-gcc`];
      const flags = ["-std=c11", "-O2", "-Wall", "-D_DEFAULT_SOURCE", source, "-o", outFor(arch)];
      if (!compilers.some((cc) => compile(cc, flags))) missing(arch, compilers);
    }
    return;
  }
  if (process.platform === "win32") {
    const targets: Record<string, string> = { x64: "x86_64", arm64: "aarch64" };
    for (const arch of ["x64", "arm64"]) {
      const target = `--target=${targets[arch]}-pc-windows-msvc`;
      const flags = ["-O2", "-Wall", "-D_CRT_SECURE_NO_WARNINGS", source, "-o", outFor(arch)];
      const built =
        compile("clang", [target, ...flags]) ||
        (arch === hostArch && compile("gcc", ["-O2", source, "-o", outFor(arch)]));
      if (!built) missing(arch, [`clang ${target}`, ...(arch === hostArch ? ["gcc"] : [])]);
    }
  }
}
