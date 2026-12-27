const { existsSync } = require("node:fs");
const { dirname, join } = require("node:path");

const { getDefaultConfig } = require("expo/metro-config");

// The one node_modules of the install. It can be above this repository (a checkout inside another
// workspace), so it is found by walking up, not by Expo's search for a workspace root.
function installedModules(from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const modules = join(dir, "node_modules");
    if (existsSync(join(modules, "expo", "package.json"))) return modules;
    if (dirname(dir) === dir) throw new Error(`No node_modules with expo above ${from}`);
  }
}

const modules = installedModules(__dirname);
const config = getDefaultConfig(__dirname);

// The workspace packages are TypeScript source; their imports name the file (`./store.ts`), which
// Metro resolves as it is.
config.watchFolders = [modules, join(__dirname, "..", "..", "packages")];
config.resolver.nodeModulesPaths = [modules];
// The editor is shipped as one built HTML file.
config.resolver.assetExts.push("html");
// lib0 (Yjs) sends React Native to a package that is not installed; its plain build uses the global
// `crypto`, which src/core/polyfills.ts completes.
config.resolver.resolveRequest = (context, name, platform) =>
  name === "lib0/webcrypto"
    ? { type: "sourceFile", filePath: join(modules, "lib0", "webcrypto.js") }
    : context.resolveRequest(context, name, platform);

module.exports = config;
