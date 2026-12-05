// What a command line asks the app to open (Electron-free, unit-tested).
//
// macOS hands deep links and folders over in `open-url`/`open-file`. Windows and Linux put them on
// the command line instead, both at launch (`process.argv`) and in the `second-instance` event's
// argv when the app is already running: `lydie://…` (the registered protocol, including the
// Google sign-in's return), `--open-folder=<path>`, and a plain path, which is what Explorer's
// "Open with" and Linux file managers pass (a `file://` URI from a desktop file's `%U`).
//
// argv[0] is the executable. An unpackaged run (`electron <app path> …`) has the app path as its
// first argument that is not a switch. Chromium and Playwright add switches of their own, also
// before the app path, so switches are skipped wherever they are, and `--` ends them.
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export type LaunchArgs = {
  folder?: string;
  deepLink?: string;
  diagnostics: boolean;
  // The Windows jump list's "New Window" task.
  newWindow?: boolean;
  // Started by the web clipper's relay: no window; the app quits again once it is not needed.
  clipper?: boolean;
};

export const NEW_WINDOW_SWITCH = "--new-window";
export const CLIPPER_SWITCH = "--clipper";

export type LaunchArgsOptions = {
  // The deep-link scheme, without "://".
  scheme: string;
  // `process.defaultApp`: run as `electron <app path>`, whose first argument is the app.
  defaultApp: boolean;
  // Relative paths are resolved against it (the second instance's working directory).
  cwd: string;
  // Only existing directories are opened from a plain argument.
  isDirectory: (path: string) => boolean;
  platform?: NodeJS.Platform;
};

export function parseLaunchArgs(argv: readonly string[], options: LaunchArgsOptions): LaunchArgs {
  const path = (options.platform ?? process.platform) === "win32" ? win32 : posix;
  const result: LaunchArgs = { diagnostics: false };
  const prefix = `${options.scheme.toLowerCase()}://`;
  let switches = true;
  let skipAppPath = options.defaultApp;
  let plainFolder: string | undefined;

  for (const raw of argv.slice(1)) {
    // A Windows shell may leave the quotes around a path it was given.
    const arg = raw.length > 1 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    if (switches && arg === "--") {
      switches = false;
      continue;
    }
    if (switches && arg.startsWith("-")) {
      if (arg.startsWith("--open-folder=")) {
        const folder = arg.slice("--open-folder=".length);
        if (folder) result.folder = path.resolve(options.cwd, folder);
      } else if (arg === "--diagnostics") {
        result.diagnostics = true;
      } else if (arg === NEW_WINDOW_SWITCH) {
        result.newWindow = true;
      } else if (arg === CLIPPER_SWITCH) {
        result.clipper = true;
      }
      continue;
    }
    if (skipAppPath) {
      skipAppPath = false;
      continue;
    }
    if (arg.toLowerCase().startsWith(prefix)) {
      result.deepLink ??= arg;
      continue;
    }
    if (plainFolder) continue;
    const candidate = toPath(arg, path, options);
    if (candidate && options.isDirectory(candidate)) plainFolder = candidate;
  }
  if (!result.folder && plainFolder) result.folder = plainFolder;
  return result;
}

function toPath(arg: string, path: typeof posix, options: LaunchArgsOptions): string | null {
  if (/^file:\/\//i.test(arg)) {
    try {
      return fileURLToPath(arg, { windows: path === win32 });
    } catch {
      return null;
    }
  }
  // Any other URL (http://, another app's scheme) is not ours to open.
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(arg)) return null;
  return path.resolve(options.cwd, arg);
}
