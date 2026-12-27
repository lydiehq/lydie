// Which update feed a packaged build reads. Electron-free so it is unit-tested.
//
// Releases live on GitHub. electron-updater's own GitHub provider takes the newest entry of the
// releases feed whatever its channel, so an alpha build would move to a newer beta or stable
// release by surprise. Instead each check resolves one release here and reads it as a generic feed:
// - a stable build (2.0.0) reads its channel file (latest-mac.yml on macOS) from /releases/latest,
//   which GitHub points at the newest published non-prerelease;
// - a prerelease build (2.0.0-alpha.1, channel "alpha") reads the releases Atom feed and takes the
//   highest newer version with the same prerelease id whose release has this platform's channel
//   file (alpha-mac.yml). The feed also lists tags without a published release: a version that is
//   still being built, a draft, or one that was never released.
// Drafts' files are in neither, so a draft release reaches nobody until it is published.
//
// One release carries every platform's channel file (`channelFileName`): the resolved release is
// the same for all of them, and electron-updater adds the platform part to the channel itself.

export type AppUpdateConfig = Readonly<Record<string, string>>;

export type ResolvedFeed = {
  // Base URL of the release's assets; the channel file and the installers are relative to it.
  readonly url: string;
  // The channel name without the platform: "alpha" reads alpha-mac.yml on macOS (channelFileName).
  readonly channel: string;
  // The release's page on GitHub: its notes, and its files for installing by hand.
  readonly releaseUrl: string;
};

// The channel file electron-updater reads on a platform and architecture, as electron-builder
// names it: `<channel>-mac.yml` for both Mac architectures (one file listing a zip per arch),
// `<channel>.yml` on Windows (one file listing an installer per arch; the updater takes the file
// whose name contains its arch), and one file per arch on Linux: `<channel>-linux.yml` for x64,
// `<channel>-linux-arm64.yml` for arm64.
export function channelFileName(channel: string, platform: string, arch: string): string {
  if (platform === "darwin") return `${channel}-mac.yml`;
  if (platform === "win32") return `${channel}.yml`;
  if (platform === "linux") return `${channel}-linux${arch === "x64" ? "" : `-${arch}`}.yml`;
  throw new Error(`No update channel file for platform ${platform}`);
}

type Version = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
};

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim());
  if (!match) return null;
  const prerelease = match[4]
    ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

// Semver precedence: a prerelease sorts before its release; identifiers compare numerically when
// both are numbers, numbers sort before strings, and a shorter list sorts first.
export function compareVersions(a: Version, b: Version): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core !== 0) return Math.sign(core);
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return Number(b.prerelease.length > 0) - Number(a.prerelease.length > 0);
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return Math.sign(x - y);
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

// "latest" for a release, the first prerelease identifier otherwise ("alpha" for 2.0.0-alpha.1).
export function channelOf(version: Version): string {
  const first = version.prerelease[0];
  return first === undefined ? "latest" : String(first);
}

// app-update.yml as electron-builder writes it: flat `key: value` lines.
export function parseAppUpdateConfig(text: string): AppUpdateConfig {
  const config: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*?)\s*$/.exec(line);
    if (!match?.[1] || match[2] === undefined) continue;
    config[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return config;
}

// Release tags in a GitHub releases Atom feed, from each entry's `/releases/tag/<tag>` link.
export function releaseTagsFromAtom(xml: string): string[] {
  const tags: string[] = [];
  for (const entry of xml.split(/<entry\b/).slice(1)) {
    const href = /<link\b[^>]*\bhref="[^"]*\/releases\/tag\/([^"/]+)"/.exec(entry)?.[1];
    if (href) tags.push(decodeURIComponent(href));
  }
  return tags;
}

// The tags newer than `currentVersion` on its channel, highest first.
export function newerReleaseTags(tags: readonly string[], currentVersion: string): string[] {
  const current = parseVersion(currentVersion);
  if (!current) return [];
  const channel = channelOf(current);
  return tags
    .flatMap((tag) => {
      const version = parseVersion(tag);
      if (!version || channelOf(version) !== channel) return [];
      return compareVersions(version, current) > 0 ? [{ tag, version }] : [];
    })
    .sort((a, b) => compareVersions(b.version, a.version))
    .map(({ tag }) => tag);
}

// How a build gets its updates:
// - install: downloaded in the background and installed when the app quits.
// - download: the app says there is one and links to the release, to install by hand.
// - none: it does not look.
//
// macOS: Squirrel.Mac installs only an update whose signature satisfies the running app's
// designated requirement, and an ad-hoc signature's is its exact code hash, so a build without a
// Developer ID never can. electron-builder writes `lydie.signed` into the packaged package.json
// (electron-builder.config.ts).
//
// Linux: an AppImage replaces its own file. A .deb belongs to root: electron-updater would run
// `pkexec bash -c 'dpkg -i …'` after the windows have closed, so every quit would end in a
// password prompt for "/bin/bash" (or, without a polkit agent, in nothing at all). Anything else
// (a Flatpak, which repackages the .deb, an extracted AppImage, a distribution's own package) has
// another way to update.
export type UpdateMethod = "install" | "download" | "none";

export function updateMethod(build: {
  platform: string;
  packageJson: unknown;
  // resources/package-type: "deb" in a .deb.
  packageType: string | null;
  // $APPIMAGE: set by the AppImage's runtime. An app started from another AppImage (a terminal)
  // inherits it, so the package type goes first.
  appImage: string | undefined;
  flatpak?: boolean;
}): UpdateMethod {
  if (build.platform === "darwin") {
    const lydie = (build.packageJson as { lydie?: { signed?: unknown } } | null)?.lydie;
    return lydie?.signed === true ? "install" : "download";
  }
  if (build.platform === "linux") {
    if (build.flatpak) return "none";
    if (build.packageType) return "download";
    return build.appImage ? "install" : "none";
  }
  return "install";
}

// Where the installed version's blockmap is (a differential download compares the two). It is next
// to the new version's with the version replaced, which is right under /releases/download/<tag>/;
// /releases/latest/download/ has only the newest release's files.
export function oldBlockMapPath(path: string, installedVersion: string): string {
  return path.replace(
    "/releases/latest/download/",
    `/releases/download/v${encodeURIComponent(installedVersion)}/`,
  );
}

// Null when there is nothing at the URL (404); throws on any other failure.
export type FetchText = (url: string) => Promise<string | null>;

// The feed for a `provider: github` app-update.yml, or null when the channel has no newer release.
export async function resolveGithubFeed(
  config: AppUpdateConfig,
  currentVersion: string,
  target: { readonly platform: string; readonly arch: string },
  fetchText: FetchText,
): Promise<ResolvedFeed | null> {
  const { owner, repo } = config;
  if (!owner || !repo) throw new Error("app-update.yml names no GitHub repository");
  const current = parseVersion(currentVersion);
  if (!current) throw new Error(`Not a semver version: ${currentVersion}`);
  const host = config.host || "github.com";
  const base = `https://${host}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`;
  const channel = channelOf(current);
  if (channel === "latest") {
    return { url: `${base}/latest/download`, channel, releaseUrl: `${base}/latest` };
  }
  const atom = await fetchText(`${base}.atom`);
  if (atom === null) throw new Error(`${base}.atom: HTTP 404`);
  const file = channelFileName(channel, target.platform, target.arch);
  for (const tag of newerReleaseTags(releaseTagsFromAtom(atom), currentVersion)) {
    const path = encodeURIComponent(tag);
    const url = `${base}/download/${path}`;
    if ((await fetchText(`${url}/${file}`)) === null) continue;
    return { url, channel, releaseUrl: `${base}/tag/${path}` };
  }
  return null;
}
