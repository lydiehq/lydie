// Puts the web clipper's relay where browsers can start it and points them at it (Electron-free;
// index.ts passes the app's paths). The relay is copied from the app into `userData/clipper/`, so
// the browsers' manifests keep a stable path when the app is moved, updated, run translocated
// from a download or as an AppImage (whose files live in a temporary mount). Next to it,
// `host.conf` says where the app listens and how to start it.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, win32 } from "node:path";

import { CLIPPER_NATIVE_HOST } from "@lydie/contract";
import type { NativeDestinations } from "@lydie/contract";

import type {
  AllowedExtensions,
  HostFiles,
  HostLocation,
  HostRegistry,
  Registration,
  Removal,
} from "./clipper-hosts.ts";
import { hostLocations, registerHosts, testLocations, unregisterHosts } from "./clipper-hosts.ts";

export const RELAY_NAME = "lydie-clipper-host";
export const relayFileName = (platform: NodeJS.Platform) =>
  platform === "win32" ? `${RELAY_NAME}.exe` : RELAY_NAME;

// Room in a socket address (sun_path is 104 bytes on macOS, 108 on Linux, with the final NUL).
const SOCKET_PATH_MAX = 100;

// Where the app listens: in the clipper folder when the path fits a socket address, else in a folder
// of its own in XDG_RUNTIME_DIR or the temp folder; on Windows a pipe named after the profile, so a
// development build never answers for the installed app.
export function socketPath(options: {
  platform: NodeJS.Platform;
  dir: string;
  env: Record<string, string | undefined>;
  tmpdir: string;
}): string {
  const tag = createHash("sha256").update(options.dir).digest("hex").slice(0, 12);
  if (options.platform === "win32") return `\\\\.\\pipe\\lydie-clipper-${tag}`;
  const inside = posix.join(options.dir, "app.sock");
  if (Buffer.byteLength(inside) <= SOCKET_PATH_MAX) return inside;
  const runtime = options.env.XDG_RUNTIME_DIR;
  const base = runtime?.startsWith("/") ? runtime : options.tmpdir;
  return posix.join(base, `lydie-clipper-${tag}`, "app.sock");
}

// The relay's rule too (`is_private_folder` in clipper-host.c): Linux's temp folder is everyone's, so
// another user can make the socket's folder first.
export function isPrivateFolder(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return !!info?.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
}

// How the relay starts the app when it is not running: in the background, without a window
// (`--clipper`). On macOS through LaunchServices (`open -g -j`), so it never takes focus and
// runs as itself, not as the relay's child.
export function launchCommand(options: {
  platform: NodeJS.Platform;
  execPath: string;
  packaged: boolean;
  // `app.getAppPath()`: what an unpackaged run passes to Electron.
  appPath: string;
  // `APPIMAGE`: the AppImage the app runs from (its execPath is in a temporary mount).
  appImage?: string;
  bundleId?: string;
}): string[] {
  const { platform, execPath } = options;
  if (!options.packaged) return [execPath, options.appPath, "--clipper"];
  if (platform === "darwin") {
    const bundle = execPath.replace(/\/Contents\/MacOS\/[^/]+$/, "");
    // A translocated copy's path is gone after a restart: let LaunchServices find the app.
    const target =
      bundle.includes("/AppTranslocation/") || bundle === execPath
        ? ["-b", options.bundleId ?? "co.lydie.app"]
        : ["-a", bundle];
    return ["/usr/bin/open", "-g", "-j", ...target, "--args", "--clipper"];
  }
  if (platform === "linux" && options.appImage) return [options.appImage, "--clipper"];
  return [execPath, "--clipper"];
}

export type HostConf = {
  socket: string;
  secret: string;
  cached: string;
  launch: string[];
  env: string[];
};

export function formatConf(conf: HostConf): string {
  const lines = [
    "# Written by Lydie for its web clipper relay (lydie-clipper-host). Rewritten on start.",
    `socket=${conf.socket}`,
    `secret=${conf.secret}`,
    `cached=${conf.cached}`,
    ...conf.launch.map((arg) => `launch=${arg}`),
    ...conf.env.map((pair) => `env=${pair}`),
  ];
  // One value per line: a newline in a path would split it.
  if (lines.some((line) => /[\r\n]/.test(line))) throw new Error("A path holds a line break");
  return `${lines.join("\n")}\n`;
}

export function secretOf(conf: string | null): string | null {
  const match = conf?.match(/^secret=([0-9a-f]{64})$/m);
  return match?.[1] ?? null;
}

export const nodeHostFiles: HostFiles = {
  exists: (path) => existsSync(path),
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  write: (path, text) => writeAtomic(path, text),
  remove: (path) => rmSync(path, { force: true }),
};

function writeAtomic(path: string, data: string | Buffer, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, data, { mode });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

// By its full path: Windows looks for a bare name in the current folder first.
const regExe = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");

// HKCU keys through reg.exe: no native module, and only when a value differs.
export const regExeRegistry: HostRegistry = {
  get: (key) =>
    new Promise((resolve) => {
      execFile(regExe, ["query", key, "/ve"], { windowsHide: true }, (error, stdout) => {
        if (error) return resolve(null);
        const match = stdout.match(/REG_SZ\s+(.*)$/m);
        resolve(match?.[1]?.trim() ?? null);
      });
    }),
  set: (key, value) =>
    new Promise((resolve, reject) => {
      execFile(
        regExe,
        ["add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"],
        { windowsHide: true },
        (error) => (error ? reject(error) : resolve()),
      );
    }),
  remove: (key) =>
    new Promise((resolve, reject) => {
      execFile(regExe, ["delete", key, "/f"], { windowsHide: true }, (error) =>
        error ? reject(error) : resolve(),
      );
    }),
};

export type ClipperSetupOptions = {
  platform: NodeJS.Platform;
  // userData: everything goes to `<dataDir>/clipper/`.
  dataDir: string;
  home: string;
  env: Record<string, string | undefined>;
  tmpdir: string;
  // The relay built for this platform, or null when this build has none.
  relaySource: string | null;
  launch: string[];
  // Environment the started app needs (development and test runs: their profile).
  launchEnv?: string[];
  allowed: AllowedExtensions;
  // Test runs: NativeMessagingHosts folders to write to instead of the browsers'.
  testHostDirs?: string[];
  registry?: HostRegistry;
  files?: HostFiles;
};

export type ClipperSetup = {
  dir: string;
  socket: string;
  secret: string;
  relay: string | null;
  register(): Promise<Registration[]>;
  writeCached(destinations: NativeDestinations): void;
};

const clipperDir = (dataDir: string) => join(dataDir, "clipper");

type LocationOptions = Pick<ClipperSetupOptions, "platform" | "home" | "env" | "testHostDirs">;

const locationsFor = (options: LocationOptions): HostLocation[] =>
  options.testHostDirs
    ? testLocations(options.testHostDirs, CLIPPER_NATIVE_HOST)
    : hostLocations({
        platform: options.platform,
        home: options.home,
        env: options.env,
        name: CLIPPER_NATIVE_HOST,
      });

// Takes this profile's relay out of the browsers again. The relay and `host.conf` stay.
export function unregisterClipper(
  options: LocationOptions & Pick<ClipperSetupOptions, "dataDir" | "registry" | "files">,
): Promise<Removal[]> {
  const dir = clipperDir(options.dataDir);
  return unregisterHosts({
    locations: locationsFor(options),
    name: CLIPPER_NATIVE_HOST,
    hostPath: join(dir, relayFileName(options.platform)),
    files: options.files ?? nodeHostFiles,
    ...(options.registry ? { registry: options.registry } : {}),
    manifestsDir: dir,
  });
}

// Copies the relay (when it changed) and writes `host.conf`. Registering with the browsers is
// `register()`, run after the first window is up.
export function setUpClipper(options: ClipperSetupOptions): ClipperSetup {
  const files = options.files ?? nodeHostFiles;
  const dir = clipperDir(options.dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const confPath = join(dir, "host.conf");
  const existing = files.read(confPath);
  const secret = secretOf(existing) ?? randomBytes(32).toString("hex");
  const socket = socketPath({
    platform: options.platform,
    dir,
    env: options.env,
    tmpdir: options.tmpdir,
  });
  if (options.platform !== "win32") {
    const folder = posix.dirname(socket);
    if (folder === dir) chmodSync(dir, 0o700);
    else mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!isPrivateFolder(folder)) throw new Error(`Other users can open ${folder}`);
  }
  const cachedPath = join(dir, "destinations.json");

  let relay: string | null = null;
  if (options.relaySource && existsSync(options.relaySource)) {
    relay = join(dir, relayFileName(options.platform));
    try {
      const bytes = readFileSync(options.relaySource);
      const current = existsSync(relay) ? readFileSync(relay) : null;
      if (!current || !current.equals(bytes)) writeAtomic(relay, bytes, 0o755);
      if (options.platform !== "win32") chmodSync(relay, 0o755);
    } catch (error) {
      // Windows: a relay a browser is running cannot be replaced; the old one still works.
      if (!existsSync(relay)) relay = null;
      console.warn("[lydie] could not update the clipper relay", error);
    }
  }

  const conf = formatConf({
    socket,
    secret,
    cached: cachedPath,
    launch: options.launch,
    env: options.launchEnv ?? [],
  });
  if (existing !== conf) writeAtomic(confPath, conf, 0o600);

  let lastCached: string | null = files.read(cachedPath);
  return {
    dir,
    socket,
    secret,
    relay,
    register: async () => {
      if (!relay) return [];
      return registerHosts({
        locations: locationsFor(options),
        name: CLIPPER_NATIVE_HOST,
        hostPath: relay,
        allowed: options.allowed,
        files,
        ...(options.registry ? { registry: options.registry } : {}),
        manifestsDir: dir,
      });
    },
    writeCached: (destinations) => {
      const text = JSON.stringify(destinations);
      if (text === lastCached) return;
      lastCached = text;
      try {
        writeAtomic(cachedPath, text, 0o600);
      } catch (error) {
        console.warn("[lydie] could not write the clipper's folder list", error);
      }
    },
  };
}
