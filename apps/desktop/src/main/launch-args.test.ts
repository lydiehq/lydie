import { describe, expect, it } from "bun:test";

import { parseLaunchArgs } from "./launch-args.ts";
import type { LaunchArgsOptions } from "./launch-args.ts";

const windows = (dirs: string[], extra: Partial<LaunchArgsOptions> = {}): LaunchArgsOptions => ({
  scheme: "lydie",
  defaultApp: false,
  cwd: "C:\\Users\\maya",
  isDirectory: (path) => dirs.some((dir) => dir.toLowerCase() === path.toLowerCase()),
  platform: "win32",
  ...extra,
});

const posixOptions = (dirs: string[], extra: Partial<LaunchArgsOptions> = {}) => ({
  scheme: "lydie",
  defaultApp: false,
  cwd: "/home/maya",
  isDirectory: (path: string) => dirs.includes(path),
  platform: "linux" as const,
  ...extra,
});

const exe = "C:\\Users\\maya\\AppData\\Local\\Programs\\Lydie\\Lydie.exe";

describe("parseLaunchArgs on Windows", () => {
  it("takes a deep link the protocol handler passes", () => {
    expect(parseLaunchArgs([exe, "lydie://auth/callback?token=abc"], windows([]))).toEqual({
      diagnostics: false,
      deepLink: "lydie://auth/callback?token=abc",
    });
  });

  it("finds it among the switches Chromium adds to a second instance", () => {
    const argv = [
      exe,
      "--allow-file-access-from-files",
      "--original-process-start-time=13385948400000000",
      "--",
      "lydie://open/doc?id=1",
    ];
    expect(parseLaunchArgs(argv, windows([])).deepLink).toBe("lydie://open/doc?id=1");
  });

  it("reads the scheme in any case", () => {
    expect(parseLaunchArgs([exe, "LYDIE://open"], windows([])).deepLink).toBe("LYDIE://open");
  });

  it("opens a folder Explorer passes, quoted or not, relative to the working directory", () => {
    const notes = "C:\\Users\\maya\\My Notes";
    expect(parseLaunchArgs([exe, notes], windows([notes])).folder).toBe(notes);
    expect(parseLaunchArgs([exe, `"${notes}"`], windows([notes])).folder).toBe(notes);
    expect(parseLaunchArgs([exe, "My Notes"], windows([notes])).folder).toBe(notes);
    expect(parseLaunchArgs([exe, "D:/notes"], windows(["D:\\notes"])).folder).toBe("D:\\notes");
  });

  it("ignores files and paths that do not exist", () => {
    expect(parseLaunchArgs([exe, "C:\\notes\\page.md"], windows([])).folder).toBeUndefined();
  });

  it("takes --open-folder= over a plain path", () => {
    const argv = [exe, "C:\\b", "--open-folder=C:\\a"];
    expect(parseLaunchArgs(argv, windows(["C:\\a", "C:\\b"])).folder).toBe("C:\\a");
    // Resolved as given; whether it opens is decided when the window opens.
    expect(parseLaunchArgs([exe, "--open-folder=notes"], windows([])).folder).toBe(
      "C:\\Users\\maya\\notes",
    );
  });

  it("skips the app path of an unpackaged run", () => {
    const electron = "C:\\repo\\node_modules\\electron\\dist\\electron.exe";
    const argv = [electron, "--inspect=0", ".", "C:\\notes"];
    expect(parseLaunchArgs(argv, windows(["C:\\repo", "C:\\notes"], { defaultApp: true }))).toEqual(
      { diagnostics: false, folder: "C:\\notes" },
    );
  });

  it("takes the jump list's New Window task", () => {
    expect(parseLaunchArgs([exe, "--new-window"], windows([]))).toEqual({
      diagnostics: false,
      newWindow: true,
    });
  });

  it("takes a start by the web clipper's relay", () => {
    expect(parseLaunchArgs([exe, "--clipper"], windows([]))).toEqual({
      diagnostics: false,
      clipper: true,
    });
  });

  it("takes a file:// URI", () => {
    expect(parseLaunchArgs([exe, "file:///C:/My%20Notes"], windows(["C:\\My Notes"])).folder).toBe(
      "C:\\My Notes",
    );
  });
});

describe("parseLaunchArgs on Linux and macOS", () => {
  const bin = "/opt/Lydie/lydie";

  it("takes a folder from a file manager, as a path or a file:// URI", () => {
    expect(parseLaunchArgs([bin, "/home/maya/notes"], posixOptions(["/home/maya/notes"]))).toEqual({
      diagnostics: false,
      folder: "/home/maya/notes",
    });
    expect(
      parseLaunchArgs([bin, "file:///home/maya/my%20notes"], posixOptions(["/home/maya/my notes"]))
        .folder,
    ).toBe("/home/maya/my notes");
    expect(parseLaunchArgs([bin, "notes"], posixOptions(["/home/maya/notes"])).folder).toBe(
      "/home/maya/notes",
    );
  });

  it("takes a deep link and a folder together", () => {
    expect(
      parseLaunchArgs(
        [bin, "--no-sandbox", "--open-folder=/srv/notes", "lydie://x"],
        posixOptions([]),
      ),
    ).toEqual({ diagnostics: false, folder: "/srv/notes", deepLink: "lydie://x" });
  });

  it("does not open other URLs, switches or the e2e launch's main script", () => {
    const argv = [
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
      "--remote-debugging-port=0",
      "/repo/apps/desktop/out/main/index.js",
      "--diagnostics",
      "https://example.com",
      "--open-folder=/tmp/x",
    ];
    expect(
      parseLaunchArgs(
        argv,
        posixOptions(["/repo/apps/desktop/out/main/index.js"], { defaultApp: true }),
      ),
    ).toEqual({
      diagnostics: true,
      folder: "/tmp/x",
    });
  });

  it("finds nothing in a plain launch", () => {
    expect(parseLaunchArgs([bin], posixOptions([]))).toEqual({ diagnostics: false });
    expect(parseLaunchArgs([], posixOptions([]))).toEqual({ diagnostics: false });
  });
});
