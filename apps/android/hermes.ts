// What Hermes brings that Gradle cannot: JSI's source, and for the tests on this computer the engine and our binding.
//
//   bun hermes.ts prepare <folder>              include/jsi, bin/hermesc, and lib with liblydiehermes in it
//   bun hermes.ts compile <folder> <from> <to>  every script of <from> as bytecode in <to>
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { $ } from "bun";

// Of one release, as `hermes` in gradle/libs.versions.toml: bytecode runs only on the engine it was made for.
const VERSION = "260318099.0.9";
const SOURCE = {
  url: `https://codeload.github.com/meta/hermes/tar.gz/refs/tags/hermes-v${VERSION}`,
  sha256: "cfc5fcad5febbf4ab44aa8f647002722d965e7f80dbe9b503631610b85bf01f5",
};
// The engine for macOS, which Meta builds for React Native. There is none for Linux: it is built from the source.
const MAC = {
  url: `https://repo1.maven.org/maven2/com/facebook/hermes/hermes-ios/${VERSION}/hermes-ios-${VERSION}-hermes-ios-release.tar.gz`,
  sha256: "41d2afb0a90a6c2acdf70951323ff95251bfdbfdee2165b5bd907dad2e9b2219",
};
// The core has async generators, and closures made in loops: Hermes takes neither as it should unless told.
const LANGUAGE = ["-Xasync-generators", "-Xes6-block-scoping"];

const isMac = process.platform === "darwin";
const [command, folder, ...rest] = process.argv.slice(2) as [string, string, ...string[]];
const at = (...parts: string[]) => join(folder, ...parts);

async function unpack({ url, sha256 }: typeof SOURCE, to: string) {
  const file = `${to}.tgz`;
  // Twice more at most, and not for long: a server that is asked too much refuses everybody here for a day.
  await $`curl -sfL --speed-limit 10000 --speed-time 15 --retry 2 --retry-max-time 300 -o ${file} ${url}`;
  const sum = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(file).arrayBuffer())
    .digest("hex");
  if (sum !== sha256) throw new Error(`${url} is not the one expected: ${sum}`);
  mkdirSync(to, { recursive: true });
  await $`tar -xzf ${file} -C ${to} --strip-components 1`;
  rmSync(file);
}

async function engine() {
  const mark = Bun.file(at("version"));
  if ((await mark.exists()) && (await mark.text()) === VERSION) return;
  rmSync(folder, { recursive: true, force: true });
  for (const each of ["include", "bin", "lib"]) mkdirSync(at(each), { recursive: true });
  const source = at("source");
  await unpack(SOURCE, source);
  await $`cp -R ${source}/API/jsi/jsi ${at("include/jsi")}`;
  if (isMac) {
    const made = at("mac");
    await unpack(MAC, made);
    await $`cp -R ${made}/destroot/include/hermes ${at("include/hermes")}`;
    await $`cp ${made}/destroot/bin/hermesc ${at("bin")}`;
    await $`cp -R ${made}/destroot/Library/Frameworks/macosx/hermesvm.framework ${at("lib")}`;
    rmSync(made, { recursive: true });
  } else {
    const made = at("made");
    await $`cmake -S ${source} -B ${made} -DCMAKE_BUILD_TYPE=Release -DHERMES_ENABLE_INTL=ON`;
    await $`cmake --build ${made} --target hermesvm hermesc -j ${navigator.hardwareConcurrency}`;
    await $`cp -R ${source}/API/hermes ${at("include/hermes")}`;
    await $`cp -R ${source}/public/hermes/Public ${at("include/hermes/Public")}`;
    await $`cp ${made}/bin/hermesc ${at("bin")}`;
    await $`cp ${made}/lib/libhermesvm.so ${at("lib")}`;
    rmSync(made, { recursive: true });
  }
  rmSync(source, { recursive: true });
  await Bun.write(at("version"), VERSION);
}

async function binding() {
  const java = process.env.JAVA_HOME;
  if (!java || !existsSync(join(java, "include/jni.h")))
    throw new Error("JAVA_HOME has no JDK, whose jni.h the binding needs");
  const system = isMac
    ? ["-F", at("lib"), "-framework", "hermesvm", "-Wl,-rpath,@loader_path"]
    : ["-L", at("lib"), "-lhermesvm", "-Wl,-rpath,$ORIGIN"];
  const includes = [
    at("include"),
    join(java, "include"),
    join(java, "include", isMac ? "darwin" : "linux"),
  ].flatMap((path) => ["-I", path]);
  const library = at("lib", isMac ? "liblydiehermes.dylib" : "liblydiehermes.so");
  const source = join(import.meta.dir, "core-host/src/main/cpp/hermes.cpp");
  await $`c++ -std=c++20 -O2 -shared -fPIC ${includes} ${source} ${system} -o ${library}`;
}

if (command === "prepare") {
  await engine();
  await binding();
} else if (command === "compile") {
  const [from, to] = rest as [string, string];
  mkdirSync(to, { recursive: true });
  const scripts = readdirSync(from).filter((name) => name.endsWith(".js"));
  if (scripts.length === 0) throw new Error(`No scripts in ${from}`);
  for (const name of scripts) {
    const made = join(to, name.replace(/\.js$/, ".hbc"));
    const { exitCode, stderr } =
      await $`${resolve(at("bin/hermesc"))} -emit-binary -O -w ${LANGUAGE} -out ${resolve(made)} ${name}`
        // By its name alone: the bytecode keeps the path it was given.
        .cwd(from)
        .nothrow()
        .quiet();
    // It quotes the line, which is the whole script.
    if (exitCode !== 0) throw new Error(`${name}: ${stderr.toString().slice(0, 300)}`);
  }
} else throw new Error("prepare or compile");
