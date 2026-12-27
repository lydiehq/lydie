// Packaging for macOS (dmg + zip), Windows (NSIS installer, one per arch) and Linux (AppImage and
// .deb), each for arm64 and x64. Releases build all three (.github/workflows/release.yml,
// RELEASING.md).
//
// Signing, driven by the environment:
// - macOS, CSC_LINK (+ CSC_KEY_PASSWORD): a Developer ID Application certificate. The app is signed
//   with it, with the hardened runtime and build/entitlements.mac.plist, and notarised with an App
//   Store Connect API key: APPLE_API_KEY (path to the .p8 file), APPLE_API_KEY_ID, APPLE_API_ISSUER.
//   A certificate without the key fails the build: a signed but unnotarised app is still blocked
//   by Gatekeeper. Without a certificate: an ad-hoc signature ("-"), and every Mac artifact name
//   ends in "-unsigned". macOS quarantines such a download ("Lydie is damaged").
// - Windows, WIN_SIGNED=true: the release workflow signs Lydie.exe and the installers through
//   SignPath (RELEASING.md), outside electron-builder. This only drops "-unsigned" from the
//   installers' names and writes the publisher into app-update.yml, so the updater installs only
//   updates signed by it. SmartScreen warns about unsigned installers.
// - Linux: AppImage and .deb are not signed.
//
// Updates: app-update.yml points at GitHub Releases of LYDIE_UPDATE_REPO ("owner/repo"; in GitHub
// Actions the repository the workflow runs in; default lydiehq/lydie). The updater resolves the
// release on the build's channel itself (src/main/update-feed.ts). LYDIE_UPDATE_URL overrides
// it with a generic feed (a folder holding the channel file and the installers; e.g. a local test
// server). The channel follows the version: 2.0.0-alpha.1 reads only alpha releases and writes
// alpha-mac.yml (macOS), alpha.yml (Windows, both installers), alpha-linux.yml (Linux x64) and
// alpha-linux-arm64.yml (`channelFileName`); 2.0.0 writes latest*.yml. Each version writes only
// its own channel's files (`generateUpdatesFilesForAllChannels: false`), so a stable release never
// lands in an alpha feed. LYDIE_UPDATE_REPO=none builds without a feed (the updater reports itself
// disabled).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Configuration } from "electron-builder";

import { unusedPackages } from "./scripts/runtime-dependencies.ts";
import { channelOf, parseVersion } from "./src/main/update-feed.ts";

const env = process.env;
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "package.json"), "utf8")) as {
  version: string;
};
const parsedVersion = parseVersion(version);
if (!parsedVersion) throw new Error(`package.json version is not semver: ${version}`);
// electron-builder derives the channel from the version for generic feeds only; a github feed
// would get latest-mac.yml for an alpha. Set it for both.
const channel = channelOf(parsedVersion);
const updateUrl = env.LYDIE_UPDATE_URL;
const updateRepo = env.LYDIE_UPDATE_REPO || env.GITHUB_REPOSITORY || "lydiehq/lydie";
const hasCertificate = !!(env.CSC_LINK || env.CSC_NAME);
const hasNotaryKey = !!(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);
if (hasCertificate && !hasNotaryKey) {
  throw new Error(
    "A signing certificate is set but APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are " +
      "not: the build would be signed but not notarised.",
  );
}
const unsigned = hasCertificate ? "" : "-unsigned";
const winSigned = env.WIN_SIGNED === "true";
const winUnsigned = winSigned ? "" : "-unsigned";
// The subject of SignPath Foundation's certificate, which signs for open source projects.
const winPublisher = "SignPath Foundation";
// The app icon, when it has been made (build/icon.icns); Electron's default otherwise. Windows
// makes its .ico from build/icon.png (1024 px). Linux installs build/icons/<size>.png into the
// hicolor theme: electron-builder would only copy a single png at its own size. The sizes are
// made from icon.png (`sips -z <n> <n> build/icon.png --out build/icons/<n>x<n>.png`).
const icon = join(import.meta.dirname, "build", "icon.icns");
const iconPng = join(import.meta.dirname, "build", "icon.png");
const linuxIcons = join(import.meta.dirname, "build", "icons");
const entitlements = join(import.meta.dirname, "build", "entitlements.mac.plist");

function newWindowAction(exec: string) {
  return {
    entry: { Actions: "new-window;" },
    desktopActions: { "new-window": { Name: "New Window", Exec: `${exec} --new-window` } },
  };
}

function publish(): Configuration["publish"] {
  if (updateUrl) return { provider: "generic", url: updateUrl, channel };
  if (updateRepo === "none") return null;
  const [owner, repo, ...rest] = updateRepo.split("/");
  if (!owner || !repo || rest.length > 0) {
    throw new Error(`LYDIE_UPDATE_REPO must be "owner/repo", got "${updateRepo}"`);
  }
  // Uploading is the release workflow's job (gh release upload); electron-builder runs with
  // --publish never and only writes app-update.yml and the channel file from this.
  return { provider: "github", owner, repo, channel };
}

const config: Configuration = {
  appId: "co.lydie.app",
  productName: "Lydie",
  copyright: "Copyright © Lydie",
  directories: { output: "dist", buildResources: "resources" },
  extraMetadata: {
    // Linux: the desktop entry is lydie.desktop and windows carry the app id "lydie" (Wayland
    // app_id, X11 WM_CLASS), which Electron takes from desktopName, so the dock matches windows to
    // the entry. The .deb's Homepage comes from here too.
    desktopName: "lydie.desktop",
    homepage: "https://lydie.co",
    // Read by the updater on macOS (updateMethod in src/main/update-feed.ts): an unsigned macOS
    // build cannot install an update, so it offers the release page instead of downloading.
    // Windows builds and the AppImage install updates either way; a .deb never does.
    lydie: { signed: hasCertificate },
  },
  // The diagnostic page (out/renderer) is development-only and stays out of the package.
  files: [
    "package.json",
    "out/main/**",
    "out/preload/**",
    // The trackpad addon (scripts/build-native.ts; macOS, universal). Unpacked as a *.node.
    "native/build/trackpad.node",
    "!**/*.map",
    // Build inputs of better-sqlite3 (it ships prebuilds): sources and node-addon-api.
    "!node_modules/better-sqlite3/{deps,src,docs,node_modules}/**",
    // Packages bundled into out/main (electron-updater and its dependencies) or only needed to
    // build addons (scripts/runtime-dependencies.ts).
    ...unusedPackages(import.meta.dirname).map((name) => `!node_modules/${name}{,/**}`),
    // Sources and docs of the packages that stay: they run from lib/ and dist/.
    "!node_modules/{@powersync/*,@parcel/watcher,comlink}/src/**",
    "!node_modules/{*,@*/*}/docs/**",
  ],
  // The web app is the UI; it is served from here over lydie-app://web. Left out: what only the
  // browser loads. The browser's database (wa-sqlite builds and their OPFS file systems: the
  // desktop's databases are in the main process), the service worker (not registered in the
  // desktop app), and KaTeX's woff/ttf fallbacks (Chromium takes the woff2 listed first).
  extraResources: [
    {
      from: "../web/dist",
      to: "web",
      filter: [
        "**/*",
        "!**/*.map",
        "!assets/*wa-sqlite*",
        "!assets/OPFS*VFS*",
        "!sw.js",
        "!assets/KaTeX_*.{ttf,woff}",
      ],
    },
    // The web clipper's relay (native/clipper-host.c, built by scripts/build-native.ts). The app
    // copies it to userData/clipper/ and points the browsers there (src/main/clipper-setup.ts).
    {
      from: "native/build/clipper-host/${platform}-${arch}",
      to: "clipper-host",
      filter: ["lydie-clipper-host", "lydie-clipper-host.exe"],
    },
  ],
  asar: true,
  // Real files for native code: PowerSync's worker (started from app.asar.unpacked, see
  // `unpackedAsar` in @lydie/store/node) dlopens its SQLite extension next to itself and imports
  // the rest of this list. Native addons (*.node) are unpacked too.
  asarUnpack: [
    "node_modules/@powersync/**",
    "node_modules/comlink/**",
    "node_modules/better-sqlite3/**",
    "node_modules/@parcel/watcher*/**",
    "**/*.node",
  ],
  // @parcel/watcher ships N-API prebuilds that work in Electron without a rebuild.
  npmRebuild: false,
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  protocols: [{ name: "Lydie", schemes: ["lydie"] }],
  // Only the native binaries of the platform and architecture being packaged (afterPack.ts).
  afterPack: "./scripts/after-pack.ts",
  generateUpdatesFilesForAllChannels: false,
  mac: {
    category: "public.app-category.productivity",
    ...(existsSync(icon) ? { icon } : {}),
    // Folders can be opened with Lydie from Finder ("Open With"); the app opens them as vaults.
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: "Folder",
          CFBundleTypeRole: "Viewer",
          LSHandlerRank: "Alternate",
          LSItemContentTypes: ["public.folder"],
        },
      ],
    },
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ],
    // Without a certificate: ad-hoc ("-"). Flipping the fuses invalidates Electron's own
    // signature and Apple Silicon refuses to run unsigned code. The hardened runtime breaks
    // ad-hoc builds, so it comes with the certificate.
    identity: hasCertificate ? undefined : "-",
    hardenedRuntime: hasCertificate,
    entitlements: hasCertificate ? entitlements : undefined,
    entitlementsInherit: hasCertificate ? entitlements : undefined,
    notarize: hasCertificate,
    artifactName: `Lydie-\${version}-\${arch}-mac${unsigned}.\${ext}`,
  },
  // The dmg is signed here and notarised and stapled by the release workflow afterwards, which
  // changes its bytes: it stays out of the channel file, where the updater only needs the zip.
  dmg: {
    artifactName: `Lydie-\${version}-\${arch}${unsigned}.\${ext}`,
    sign: hasCertificate,
    writeUpdateInfo: false,
  },
  win: {
    ...(existsSync(iconPng) ? { icon: iconPng } : {}),
    target: [{ target: "nsis", arch: ["x64", "arm64"] }],
    ...(winSigned ? { signtoolOptions: { publisherName: [winPublisher] } } : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    // One installer per arch instead of one carrying both: half the download. alpha.yml lists
    // both and electron-updater takes the one whose name contains its arch.
    buildUniversalInstaller: false,
    // "Open in Lydie" on folders in Explorer.
    include: join(import.meta.dirname, "build", "installer.nsh"),
    artifactName: `Lydie-Setup-\${version}-\${arch}${winUnsigned}.\${ext}`,
  },
  linux: {
    // The binary and the desktop entry are "lydie" (lydie.desktop, with the lydie:// handler from
    // `protocols`), and StartupWMClass follows desktopName.
    executableName: "lydie",
    syncDesktopName: true,
    ...(existsSync(linuxIcons) ? { icon: linuxIcons } : {}),
    category: "Office",
    synopsis: "Notes and documents in Markdown",
    description: "Lydie: a writing app for a folder of Markdown files, or a synced workspace.",
    maintainer: "Lydie",
    target: [
      { target: "AppImage", arch: ["x64", "arm64"] },
      { target: "deb", arch: ["x64", "arm64"] },
    ],
    artifactName: "Lydie-${version}-${arch}.${ext}",
  },
  // "New Window" in the dock's and launcher's menu: a new window in the running app. Set per
  // target, not under `linux`: electron-builder merges a target's options into `linux` by
  // reference, so an AppImage override would change the .deb's entry too.
  deb: { packageName: "lydie", desktop: newWindowAction("/opt/Lydie/lydie") },
  // The AppImage starts through AppRun, which adds --no-sandbox where Chromium's sandbox cannot work,
  // and tools that integrate it rewrite each Exec to the AppImage's path.
  appImage: { desktop: newWindowAction("AppRun") },
  // The AppImage carries its own FUSE: the default runtime needs libfuse2, and on arm64 a libz.so that
  // only developer packages have, so it did not start on a plain Ubuntu 26.04.
  toolsets: { appimage: "1.0.3" },
  publish: publish(),
};

export default config;
