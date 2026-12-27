import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  allowedCaller,
  hostLocations,
  hostManifest,
  registerHosts,
  testLocations,
  unregisterHosts,
} from "./clipper-hosts.ts";
import type { HostFiles, HostRegistry } from "./clipper-hosts.ts";

const NAME = "co.lydie.clipper";
const CHROME_ID = "abcdefghijklmnopabcdefghijklmnop";
const allowed = { chrome: [CHROME_ID], firefox: ["clipper@lydie.co"] };

function memoryFiles(existing: string[] = []) {
  const files = new Map<string, string>();
  const dirs = new Set(existing);
  const writes: string[] = [];
  const api: HostFiles = {
    exists: (path) => dirs.has(path) || files.has(path),
    read: (path) => files.get(path) ?? null,
    write: (path, text) => {
      writes.push(path);
      files.set(path, text);
    },
    remove: (path) => void files.delete(path),
  };
  return { api, files, writes };
}

describe("where browsers look for the host", () => {
  test("macOS: each Chromium browser's profile folder, and Mozilla's for Firefox", () => {
    const locations = hostLocations({
      platform: "darwin",
      home: "/Users/maya",
      env: {},
      name: NAME,
    });
    const byBrowser = Object.fromEntries(
      locations.map((l) => [l.browser, l.kind === "file" ? l.manifest : l.key]),
    );
    const support = "/Users/maya/Library/Application Support";
    expect(byBrowser["Google Chrome"]).toBe(
      `${support}/Google/Chrome/NativeMessagingHosts/${NAME}.json`,
    );
    expect(byBrowser["Arc"]).toBe(`${support}/Arc/User Data/NativeMessagingHosts/${NAME}.json`);
    expect(byBrowser["Brave"]).toBe(
      `${support}/BraveSoftware/Brave-Browser/NativeMessagingHosts/${NAME}.json`,
    );
    expect(byBrowser["Microsoft Edge"]).toBe(
      `${support}/Microsoft Edge/NativeMessagingHosts/${NAME}.json`,
    );
    expect(byBrowser["Firefox"]).toBe(`${support}/Mozilla/NativeMessagingHosts/${NAME}.json`);
  });

  test("Linux: ~/.config (or XDG_CONFIG_HOME), and ~/.mozilla for Firefox", () => {
    const plain = hostLocations({ platform: "linux", home: "/home/maya", env: {}, name: NAME });
    const chrome = plain.find((l) => l.browser === "Google Chrome");
    expect(chrome?.kind === "file" && chrome.manifest).toBe(
      `/home/maya/.config/google-chrome/NativeMessagingHosts/${NAME}.json`,
    );
    const firefox = plain.find((l) => l.browser === "Firefox");
    expect(firefox?.kind === "file" && firefox.manifest).toBe(
      `/home/maya/.mozilla/native-messaging-hosts/${NAME}.json`,
    );
    const xdg = hostLocations({
      platform: "linux",
      home: "/home/maya",
      env: { XDG_CONFIG_HOME: "/data/config" },
      name: NAME,
    });
    expect(xdg.find((l) => l.browser === "Chromium")?.profile).toBe("/data/config/chromium");
  });

  test("Windows: HKCU keys per vendor, checked against the profile in LOCALAPPDATA", () => {
    const locations = hostLocations({
      platform: "win32",
      home: "C:\\Users\\sam",
      env: {
        LOCALAPPDATA: "C:\\Users\\sam\\AppData\\Local",
        APPDATA: "C:\\Users\\sam\\AppData\\Roaming",
      },
      name: NAME,
    });
    const chrome = locations.find((l) => l.browser === "Google Chrome");
    expect(chrome).toMatchObject({
      kind: "registry",
      key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`,
      profile: "C:\\Users\\sam\\AppData\\Local\\Google\\Chrome\\User Data",
    });
    expect(locations.find((l) => l.browser === "Firefox")).toMatchObject({
      key: `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${NAME}`,
      profile: "C:\\Users\\sam\\AppData\\Roaming\\Mozilla\\Firefox",
    });
  });
});

describe("the host manifest", () => {
  test("Chromium lists our extensions' origins, Firefox our add-on ids", () => {
    expect(hostManifest("chromium", { name: NAME, path: "/relay", allowed })).toEqual({
      name: NAME,
      description: "Lydie: saves web clips to folders on this computer",
      path: "/relay",
      type: "stdio",
      allowed_origins: [`chrome-extension://${CHROME_ID}/`],
    });
    expect(hostManifest("firefox", { name: NAME, path: "/relay", allowed })).toMatchObject({
      allowed_extensions: ["clipper@lydie.co"],
    });
  });

  test("none without an extension to allow", () => {
    expect(
      hostManifest("chromium", {
        name: NAME,
        path: "/relay",
        allowed: { chrome: [], firefox: [] },
      }),
    ).toBeNull();
  });
});

describe("registering", () => {
  const mac = hostLocations({ platform: "darwin", home: "/Users/maya", env: {}, name: NAME });
  const support = "/Users/maya/Library/Application Support";

  test("only browsers that are installed, and only when the file differs", async () => {
    const { api, files, writes } = memoryFiles([`${support}/Google/Chrome`, `${support}/Firefox`]);
    const options = { locations: mac, name: NAME, hostPath: "/relay", allowed, files: api };
    const first = await registerHosts(options);
    expect(first).toEqual([
      { browser: "Google Chrome", written: true },
      { browser: "Firefox", written: true },
    ]);
    const manifest = JSON.parse(
      files.get(`${support}/Google/Chrome/NativeMessagingHosts/${NAME}.json`)!,
    );
    expect(manifest.path).toBe("/relay");
    const second = await registerHosts(options);
    expect(second.every((r) => !r.written)).toBe(true);
    expect(writes).toHaveLength(2);
    // The app moved: the relay's path changed, so both are written again.
    await registerHosts({ ...options, hostPath: "/elsewhere/relay" });
    expect(writes).toHaveLength(4);
  });

  test("a browser that fails does not stop the others", async () => {
    const { api } = memoryFiles([`${support}/Google/Chrome`, `${support}/Vivaldi`]);
    const failing: HostFiles = {
      ...api,
      write: (path, text) => {
        if (path.includes("Chrome")) throw new Error("read-only");
        api.write(path, text);
      },
    };
    const results = await registerHosts({
      locations: mac,
      name: NAME,
      hostPath: "/relay",
      allowed,
      files: failing,
    });
    expect(results).toEqual([
      { browser: "Google Chrome", written: false, error: "read-only" },
      { browser: "Vivaldi", written: true },
    ]);
  });

  test("Windows: a manifest file per family, the key set only when it differs, both removed", async () => {
    const local = "C:\\Users\\sam\\AppData\\Local";
    const locations = hostLocations({
      platform: "win32",
      home: "C:\\Users\\sam",
      env: { LOCALAPPDATA: local, APPDATA: "C:\\Users\\sam\\AppData\\Roaming" },
      name: NAME,
    });
    const { api, files } = memoryFiles([
      `${local}\\Google\\Chrome\\User Data`,
      `${local}\\Google\\Chrome SxS\\User Data`,
    ]);
    const keys = new Map<string, string>();
    const sets: string[] = [];
    let locked = false;
    const registry: HostRegistry = {
      get: async (key) => keys.get(key) ?? null,
      set: async (key, value) => {
        sets.push(key);
        keys.set(key, value);
      },
      remove: async (key) => {
        if (locked) throw new Error("access denied");
        keys.delete(key);
      },
    };
    const options = {
      locations,
      name: NAME,
      hostPath: "C:\\Users\\sam\\AppData\\Roaming\\Lydie\\clipper\\lydie-clipper-host.exe",
      allowed,
      files: api,
      registry,
      manifestsDir: "C:\\Users\\sam\\AppData\\Roaming\\Lydie\\clipper",
    };
    await registerHosts(options);
    const manifestPath = `C:\\Users\\sam\\AppData\\Roaming\\Lydie\\clipper\\${NAME}.chromium.json`;
    // Chrome and Chrome Canary share Google's key: it is set once.
    expect(sets).toEqual([`HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`]);
    expect(keys.get(sets[0]!)).toBe(manifestPath);
    expect(JSON.parse(files.get(manifestPath)!).path).toBe(options.hostPath);
    await registerHosts(options);
    expect(sets).toHaveLength(1);

    // A key that cannot be removed keeps its manifest, so the next start tries again.
    locked = true;
    expect(await unregisterHosts(options)).toEqual([
      { browser: "Google Chrome Canary", error: "access denied" },
    ]);
    expect(files.has(manifestPath)).toBe(true);
    locked = false;
    await unregisterHosts(options);
    expect(keys.size).toBe(0);
    expect(files.size).toBe(0);
  });

  test("test runs write into the folders they name", async () => {
    const { api, files } = memoryFiles(["/tmp/profile/NativeMessagingHosts"]);
    await registerHosts({
      locations: testLocations(["/tmp/profile/NativeMessagingHosts"], NAME),
      name: NAME,
      hostPath: "/relay",
      allowed,
      files: api,
    });
    expect([...files.keys()]).toEqual([join("/tmp/profile/NativeMessagingHosts", `${NAME}.json`)]);
  });
});

describe("the caller", () => {
  test("Chrome's origin must be one of our extensions", () => {
    expect(allowedCaller([`chrome-extension://${CHROME_ID}/`], allowed)).toBe(true);
    expect(allowedCaller([`chrome-extension://${"b".repeat(32)}/`], allowed)).toBe(false);
    expect(allowedCaller([`chrome-extension://${CHROME_ID}/`, "--parent-window=0"], allowed)).toBe(
      true,
    );
    expect(allowedCaller(["https://example.com/"], allowed)).toBe(false);
    expect(allowedCaller([], allowed)).toBe(false);
  });

  test("Firefox passes the manifest's path, then the add-on id", () => {
    expect(allowedCaller(["/path/co.lydie.clipper.json", "clipper@lydie.co"], allowed)).toBe(true);
    expect(allowedCaller(["/path/co.lydie.clipper.json", "other@example.com"], allowed)).toBe(
      false,
    );
  });
});
