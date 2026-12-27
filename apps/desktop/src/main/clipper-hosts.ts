// Registers the web clipper's native messaging host with the browsers this user has (Electron-free,
// unit-tested per OS). Chromium browsers and Firefox look for `<host name>.json` in a folder of
// their own (macOS, Linux) or for a registry key pointing at it (Windows). Only browsers whose
// profile folder exists are touched, and a file or key is written only when it differs.
import { join, posix, win32 } from "node:path";

export type BrowserFamily = "chromium" | "firefox";

export type HostLocation = {
  browser: string;
  family: BrowserFamily;
  // The browser is installed (has run) when this folder exists.
  profile: string;
} & (
  | { kind: "file"; manifest: string }
  // Windows: HKCU key whose default value is the manifest's path.
  | { kind: "registry"; key: string }
);

type Entry = { browser: string; family: BrowserFamily; profile: string; hosts: string };

// Per-user locations. Chrome for Testing has had its own since Chrome 146.
function macEntries(home: string): Entry[] {
  const support = posix.join(home, "Library", "Application Support");
  const chromium = (browser: string, folder: string): Entry => {
    const profile = posix.join(support, folder);
    return {
      browser,
      family: "chromium",
      profile,
      hosts: posix.join(profile, "NativeMessagingHosts"),
    };
  };
  return [
    chromium("Google Chrome", "Google/Chrome"),
    chromium("Google Chrome Beta", "Google/Chrome Beta"),
    chromium("Google Chrome Dev", "Google/Chrome Dev"),
    chromium("Google Chrome Canary", "Google/Chrome Canary"),
    chromium("Google Chrome for Testing", "Google/ChromeForTesting"),
    chromium("Chromium", "Chromium"),
    chromium("Microsoft Edge", "Microsoft Edge"),
    chromium("Microsoft Edge Beta", "Microsoft Edge Beta"),
    chromium("Microsoft Edge Dev", "Microsoft Edge Dev"),
    chromium("Microsoft Edge Canary", "Microsoft Edge Canary"),
    chromium("Brave", "BraveSoftware/Brave-Browser"),
    chromium("Brave Beta", "BraveSoftware/Brave-Browser-Beta"),
    chromium("Brave Nightly", "BraveSoftware/Brave-Browser-Nightly"),
    chromium("Arc", "Arc/User Data"),
    chromium("Vivaldi", "Vivaldi"),
    {
      browser: "Firefox",
      family: "firefox",
      profile: posix.join(support, "Firefox"),
      hosts: posix.join(support, "Mozilla", "NativeMessagingHosts"),
    },
  ];
}

function linuxEntries(home: string, env: Record<string, string | undefined>): Entry[] {
  const config = env.XDG_CONFIG_HOME?.startsWith("/")
    ? env.XDG_CONFIG_HOME
    : posix.join(home, ".config");
  const chromium = (browser: string, folder: string): Entry => {
    const profile = posix.join(config, folder);
    return {
      browser,
      family: "chromium",
      profile,
      hosts: posix.join(profile, "NativeMessagingHosts"),
    };
  };
  return [
    chromium("Google Chrome", "google-chrome"),
    chromium("Google Chrome Beta", "google-chrome-beta"),
    chromium("Google Chrome Dev", "google-chrome-unstable"),
    chromium("Google Chrome for Testing", "google-chrome-for-testing"),
    chromium("Chromium", "chromium"),
    chromium("Microsoft Edge", "microsoft-edge"),
    chromium("Microsoft Edge Beta", "microsoft-edge-beta"),
    chromium("Microsoft Edge Dev", "microsoft-edge-dev"),
    chromium("Brave", "BraveSoftware/Brave-Browser"),
    chromium("Brave Beta", "BraveSoftware/Brave-Browser-Beta"),
    chromium("Brave Nightly", "BraveSoftware/Brave-Browser-Nightly"),
    chromium("Vivaldi", "vivaldi"),
    {
      browser: "Firefox",
      family: "firefox",
      profile: posix.join(home, ".mozilla"),
      hosts: posix.join(home, ".mozilla", "native-messaging-hosts"),
    },
  ];
}

// Windows keys are per vendor, not per channel: Chrome's stable, beta, dev and canary share one.
function windowsEntries(env: Record<string, string | undefined>): Entry[] {
  const local = env.LOCALAPPDATA ?? "";
  const roaming = env.APPDATA ?? "";
  const chromium = (browser: string, folder: string, key: string): Entry => ({
    browser,
    family: "chromium",
    profile: win32.join(local, folder, "User Data"),
    hosts: `HKCU\\Software\\${key}\\NativeMessagingHosts`,
  });
  return [
    chromium("Google Chrome", "Google\\Chrome", "Google\\Chrome"),
    chromium("Google Chrome Beta", "Google\\Chrome Beta", "Google\\Chrome"),
    chromium("Google Chrome Canary", "Google\\Chrome SxS", "Google\\Chrome"),
    chromium("Chromium", "Chromium", "Chromium"),
    chromium("Microsoft Edge", "Microsoft\\Edge", "Microsoft\\Edge"),
    chromium("Brave", "BraveSoftware\\Brave-Browser", "BraveSoftware\\Brave-Browser"),
    chromium("Vivaldi", "Vivaldi", "Vivaldi"),
    {
      browser: "Firefox",
      family: "firefox",
      profile: win32.join(roaming, "Mozilla", "Firefox"),
      hosts: "HKCU\\Software\\Mozilla\\NativeMessagingHosts",
    },
  ];
}

export function hostLocations(options: {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  name: string;
}): HostLocation[] {
  const { platform, home, env, name } = options;
  if (platform === "win32") {
    return windowsEntries(env).map(({ browser, family, profile, hosts }) => ({
      browser,
      family,
      profile,
      kind: "registry" as const,
      key: `${hosts}\\${name}`,
    }));
  }
  const entries =
    platform === "darwin" ? macEntries(home) : platform === "linux" ? linuxEntries(home, env) : [];
  return entries.map(({ browser, family, profile, hosts }) => ({
    browser,
    family,
    profile,
    kind: "file" as const,
    manifest: posix.join(hosts, `${name}.json`),
  }));
}

export type AllowedExtensions = { chrome: readonly string[]; firefox: readonly string[] };

// The manifest a browser family reads. Chromium lists origins, Firefox add-on ids.
export function hostManifest(
  family: BrowserFamily,
  options: { name: string; path: string; allowed: AllowedExtensions },
): object | null {
  const base = {
    name: options.name,
    description: "Lydie: saves web clips to folders on this computer",
    path: options.path,
    type: "stdio",
  };
  if (family === "chromium") {
    if (options.allowed.chrome.length === 0) return null;
    return {
      ...base,
      allowed_origins: options.allowed.chrome.map((id) => `chrome-extension://${id}/`),
    };
  }
  if (options.allowed.firefox.length === 0) return null;
  return { ...base, allowed_extensions: [...options.allowed.firefox] };
}

// Chrome Web Store and unpacked extension ids: 32 letters from a to p.
export const isChromeExtensionId = (id: string) => /^[a-p]{32}$/.test(id);

// Whether the browser that started the relay is one of ours. Chrome passes the caller's origin as
// the first argument; Firefox passes the manifest's path and then the add-on's id.
export function allowedCaller(args: readonly string[], allowed: AllowedExtensions): boolean {
  const [first, second] = args;
  const origin = first?.match(/^chrome-extension:\/\/([a-p]{32})\/?$/);
  if (origin) return allowed.chrome.includes(origin[1]!);
  return !!second && allowed.firefox.includes(second);
}

export type HostFiles = {
  exists(path: string): boolean;
  read(path: string): string | null;
  // Creates the parent folders.
  write(path: string, text: string): void;
  remove(path: string): void;
};

export type HostRegistry = {
  // The key's default value, or null when there is none.
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};

export type Registration = { browser: string; written: boolean; error?: string };

export type RegisterOptions = {
  locations: HostLocation[];
  name: string;
  // The relay the manifests point at.
  hostPath: string;
  allowed: AllowedExtensions;
  files: HostFiles;
  registry?: HostRegistry;
  // Windows: where the manifests the keys point at are kept.
  manifestsDir?: string;
};

// Best effort: a browser that fails is reported and the others still get theirs.
export async function registerHosts(options: RegisterOptions): Promise<Registration[]> {
  const { files, name } = options;
  const results: Registration[] = [];
  for (const location of options.locations) {
    if (!files.exists(location.profile)) continue;
    const manifest = hostManifest(location.family, {
      name,
      path: options.hostPath,
      allowed: options.allowed,
    });
    if (!manifest) continue;
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    try {
      if (location.kind === "file") {
        const written = files.read(location.manifest) !== text;
        if (written) files.write(location.manifest, text);
        results.push({ browser: location.browser, written });
        continue;
      }
      if (!options.registry || !options.manifestsDir) continue;
      const path = win32.join(options.manifestsDir, `${name}.${location.family}.json`);
      let written = false;
      if (files.read(path) !== text) {
        files.write(path, text);
        written = true;
      }
      if ((await options.registry.get(location.key)) !== path) {
        await options.registry.set(location.key, path);
        written = true;
      }
      results.push({ browser: location.browser, written });
    } catch (error) {
      results.push({
        browser: location.browser,
        written: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

export type Removal = { browser: string; error?: string };

// Takes back what `registerHosts` wrote. A manifest naming another relay (a development build's,
// another profile's) is left alone.
export async function unregisterHosts(
  options: Omit<RegisterOptions, "allowed">,
): Promise<Removal[]> {
  const { files, name, registry, manifestsDir } = options;
  const results: Removal[] = [];
  const attempt = async (browser: string, remove: () => void | Promise<void>) => {
    try {
      await remove();
      results.push({ browser });
      return true;
    } catch (error) {
      results.push({ browser, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  };
  for (const location of options.locations) {
    if (location.kind !== "file") continue;
    if (manifestPath(files.read(location.manifest)) !== options.hostPath) continue;
    await attempt(location.browser, () => files.remove(location.manifest));
  }
  if (!registry || !manifestsDir) return results;
  for (const family of ["chromium", "firefox"] as const) {
    const manifest = win32.join(manifestsDir, `${name}.${family}.json`);
    // Without it no key was written, which spares everyone else a reg.exe per browser.
    if (!files.exists(manifest)) continue;
    const browsers = new Map<string, string>();
    for (const location of options.locations) {
      if (location.kind === "registry" && location.family === family)
        browsers.set(location.key, location.browser);
    }
    let removed = true;
    for (const [key, browser] of browsers) {
      if ((await registry.get(key)) === null) continue;
      removed = (await attempt(browser, () => registry.remove(key))) && removed;
    }
    // Last, and only without a key left: it is what the next start goes by.
    if (removed) await attempt(family, () => files.remove(manifest));
  }
  return results;
}

function manifestPath(text: string | null): string | null {
  try {
    const manifest = JSON.parse(text ?? "null") as { path?: unknown } | null;
    return typeof manifest?.path === "string" ? manifest.path : null;
  } catch {
    return null;
  }
}

// Test runs name the NativeMessagingHosts folders to write to instead of the browsers' own (a
// Chromium started with `--user-data-dir` reads `<dir>/NativeMessagingHosts`).
export function testLocations(dirs: readonly string[], name: string): HostLocation[] {
  return dirs.map((dir) => ({
    browser: `test:${dir}`,
    family: "chromium",
    profile: dir,
    kind: "file",
    manifest: join(dir, `${name}.json`),
  }));
}
