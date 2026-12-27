// Linux: an AppImage that was only downloaded and run has no desktop entry, so nothing on the
// system knows its link scheme (`app.setAsDefaultProtocolClient` needs the entry to exist, and a
// tool that integrates AppImages names the entry its own way). The app writes a hidden entry of
// its own that starts this AppImage and makes it the scheme's handler. Electron-free.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Not `lydie.desktop`: that name in the home folder would hide the entry a .deb installs.
export const HANDLER_ENTRY = "lydie-url-handler.desktop";

// An Exec argument: quoted by the Exec rules, then escaped as a desktop-entry string, the two
// layers a launcher undoes in turn. Null for a path no entry can hold: a line break, or a "%",
// which GLib looks for on disk as the "%%" the entry has to spell it with.
export function execArgument(path: string): string | null {
  if (/[\n\r%]/.test(path)) return null;
  const quoted = `"${path.replace(/["`$\\]/g, "\\$&")}"`;
  return quoted.replace(/\\/g, "\\\\");
}

export function handlerEntry(appImage: string, scheme: string): string | null {
  const exec = execArgument(appImage);
  if (!exec) return null;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Lydie",
    `Exec=${exec} %U`,
    `MimeType=x-scheme-handler/${scheme};`,
    "NoDisplay=true",
    "Terminal=false",
    "",
  ].join("\n");
}

export type RegisterOptions = {
  // $APPIMAGE: the file the person runs. The app's own executable is inside a mount that is gone
  // when the app quits.
  appImage: string;
  scheme: string;
  env?: NodeJS.ProcessEnv;
  run?: (command: string, args: string[]) => Promise<void>;
};

const runCommand = (command: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    execFile(command, args, { timeout: 10_000 }, (error) => (error ? reject(error) : resolve()));
  });

// Written again on every start, so the entry follows an AppImage that was moved or renamed.
// Throws when the entry cannot be written or registered; the caller only logs it.
export async function registerAppImageScheme(options: RegisterOptions): Promise<string> {
  const env = options.env ?? process.env;
  const entry = handlerEntry(options.appImage, options.scheme);
  if (!entry) throw new Error("the AppImage's path cannot be written to a desktop entry");
  const dir = join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "applications");
  const file = join(dir, HANDLER_ENTRY);
  const current = await readFile(file, "utf8").catch(() => null);
  if (current !== entry) {
    await mkdir(dir, { recursive: true });
    await writeFile(file, entry);
  }
  await (options.run ?? runCommand)("xdg-mime", [
    "default",
    HANDLER_ENTRY,
    `x-scheme-handler/${options.scheme}`,
  ]);
  return file;
}
