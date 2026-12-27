import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CLIPPER_NATIVE_HOST } from "@lydie/contract";

import {
  formatConf,
  launchCommand,
  nodeHostFiles,
  relayFileName,
  secretOf,
  setUpClipper,
  socketPath,
  unregisterClipper,
} from "./clipper-setup.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-clipper-setup-")));
  dirs.push(dir);
  return dir;
}

describe("where the app listens", () => {
  test("in the clipper folder when the path fits a socket address", () => {
    const dir = "/Users/maya/Library/Application Support/Lydie/clipper";
    expect(socketPath({ platform: "darwin", dir, env: {}, tmpdir: "/var/folders/x/T" })).toBe(
      `${dir}/app.sock`,
    );
  });

  test("a long profile path falls back to a folder in the runtime or temp folder", () => {
    const dir = `/home/maya/${"very-long-folder-name/".repeat(5)}Lydie/clipper`;
    const linux = socketPath({
      platform: "linux",
      dir,
      env: { XDG_RUNTIME_DIR: "/run/user/1000" },
      tmpdir: "/tmp",
    });
    expect(linux).toMatch(/^\/run\/user\/1000\/lydie-clipper-[0-9a-f]{12}\/app\.sock$/);
    const mac = socketPath({ platform: "darwin", dir, env: {}, tmpdir: "/var/folders/ab/T" });
    expect(mac).toMatch(/^\/var\/folders\/ab\/T\/lydie-clipper-[0-9a-f]{12}\/app\.sock$/);
  });

  test("Windows: a pipe named after the profile", () => {
    const a = socketPath({ platform: "win32", dir: "C:\\a", env: {}, tmpdir: "" });
    const b = socketPath({ platform: "win32", dir: "C:\\b", env: {}, tmpdir: "" });
    expect(a).toMatch(/^\\\\\.\\pipe\\lydie-clipper-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe("how the relay starts the app", () => {
  test("macOS: in the background through LaunchServices", () => {
    expect(
      launchCommand({
        platform: "darwin",
        execPath: "/Applications/Lydie.app/Contents/MacOS/Lydie",
        packaged: true,
        appPath: "",
      }),
    ).toEqual([
      "/usr/bin/open",
      "-g",
      "-j",
      "-a",
      "/Applications/Lydie.app",
      "--args",
      "--clipper",
    ]);
  });

  test("macOS: a translocated app by its bundle id", () => {
    expect(
      launchCommand({
        platform: "darwin",
        execPath: "/private/var/folders/x/AppTranslocation/ABC/d/Lydie.app/Contents/MacOS/Lydie",
        packaged: true,
        appPath: "",
      }),
    ).toEqual(["/usr/bin/open", "-g", "-j", "-b", "co.lydie.app", "--args", "--clipper"]);
  });

  test("Linux: the AppImage, not its temporary mount", () => {
    expect(
      launchCommand({
        platform: "linux",
        execPath: "/tmp/.mount_LydieX/lydie",
        packaged: true,
        appPath: "",
        appImage: "/home/maya/Apps/Lydie.AppImage",
      }),
    ).toEqual(["/home/maya/Apps/Lydie.AppImage", "--clipper"]);
    expect(
      launchCommand({
        platform: "linux",
        execPath: "/opt/Lydie/lydie",
        packaged: true,
        appPath: "",
      }),
    ).toEqual(["/opt/Lydie/lydie", "--clipper"]);
  });

  test("Windows, and unpackaged runs", () => {
    expect(
      launchCommand({
        platform: "win32",
        execPath: "C:\\Lydie\\Lydie.exe",
        packaged: true,
        appPath: "",
      }),
    ).toEqual(["C:\\Lydie\\Lydie.exe", "--clipper"]);
    expect(
      launchCommand({
        platform: "darwin",
        execPath: "/e/Electron",
        packaged: false,
        appPath: "/repo/app",
      }),
    ).toEqual(["/e/Electron", "/repo/app", "--clipper"]);
  });
});

describe("host.conf", () => {
  test("one value per line, and no line breaks smuggled in a path", () => {
    const conf = formatConf({
      socket: "/s",
      secret: "a".repeat(64),
      cached: "/c.json",
      launch: ["/usr/bin/open", "-g"],
      env: ["LYDIE_USER_DATA=/u"],
    });
    expect(conf.split("\n").slice(1)).toEqual([
      "socket=/s",
      `secret=${"a".repeat(64)}`,
      "cached=/c.json",
      "launch=/usr/bin/open",
      "launch=-g",
      "env=LYDIE_USER_DATA=/u",
      "",
    ]);
    expect(secretOf(conf)).toBe("a".repeat(64));
    expect(() =>
      formatConf({ socket: "/s\nlaunch=/bin/evil", secret: "", cached: "", launch: [], env: [] }),
    ).toThrow();
  });
});

describe("setting up", () => {
  function fixture() {
    const base = tempDir();
    const relaySource = join(base, "app", relayFileName(process.platform));
    mkdirSync(join(base, "app"));
    writeFileSync(relaySource, "relay v1");
    const hosts = join(base, "profile", "NativeMessagingHosts");
    mkdirSync(hosts, { recursive: true });
    const options = {
      platform: process.platform,
      dataDir: join(base, "user-data"),
      home: base,
      env: {},
      tmpdir: tmpdir(),
      relaySource,
      launch: ["/bin/lydie", "--clipper"],
      allowed: { chrome: ["abcdefghijklmnopabcdefghijklmnop"], firefox: [] },
      testHostDirs: [hosts],
    };
    return { base, relaySource, hosts, options };
  }

  test("copies the relay out of the app, keeps the secret, and registers it", async () => {
    const { relaySource, hosts, options } = fixture();
    const first = setUpClipper(options);
    expect(first.relay).toBe(join(options.dataDir, "clipper", relayFileName(process.platform)));
    expect(readFileSync(first.relay!, "utf8")).toBe("relay v1");
    if (process.platform !== "win32") {
      expect(statSync(first.relay!).mode & 0o777).toBe(0o755);
      expect(statSync(join(first.dir, "host.conf")).mode & 0o777).toBe(0o600);
      expect(statSync(first.dir).mode & 0o777).toBe(0o700);
    }
    const conf = readFileSync(join(first.dir, "host.conf"), "utf8");
    expect(conf).toContain(`socket=${first.socket}`);
    expect(conf).toContain("launch=/bin/lydie\nlaunch=--clipper\n");

    expect(await first.register()).toEqual([{ browser: `test:${hosts}`, written: true }]);
    const manifest = JSON.parse(readFileSync(join(hosts, `${CLIPPER_NATIVE_HOST}.json`), "utf8"));
    expect(manifest).toMatchObject({
      name: CLIPPER_NATIVE_HOST,
      path: first.relay,
      type: "stdio",
      allowed_origins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/"],
    });

    // An update ships a new relay: the copy follows; the secret stays.
    writeFileSync(relaySource, "relay v2");
    const second = setUpClipper(options);
    expect(readFileSync(second.relay!, "utf8")).toBe("relay v2");
    expect(second.secret).toBe(first.secret);
    expect(await second.register()).toEqual([{ browser: `test:${hosts}`, written: false }]);
  });

  test("unregistering removes this profile's manifest, not another one's", async () => {
    const { hosts, options } = fixture();
    const manifest = join(hosts, `${CLIPPER_NATIVE_HOST}.json`);
    await setUpClipper(options).register();
    await unregisterClipper({ ...options, dataDir: join(options.dataDir, "other") });
    expect(existsSync(manifest)).toBe(true);
    expect(await unregisterClipper(options)).toEqual([{ browser: `test:${hosts}` }]);
    expect(existsSync(manifest)).toBe(false);
  });

  test("a file that cannot be replaced leaves no temporary one behind", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "taken", "inside"), { recursive: true });
    expect(() => nodeHostFiles.write(join(dir, "taken"), "text")).toThrow();
    expect(readdirSync(dir)).toEqual(["taken"]);
  });

  test.skipIf(process.platform === "win32")(
    "a socket outside the profile gets a folder only this user can open, or is refused",
    () => {
      const { base, options } = fixture();
      const long = {
        ...options,
        dataDir: join(base, "long".repeat(30)),
        tmpdir: join(base, "tmp"),
      };
      mkdirSync(long.tmpdir);
      const folder = dirname(setUpClipper(long).socket);
      expect(dirname(folder)).toBe(long.tmpdir);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      chmodSync(folder, 0o755);
      expect(() => setUpClipper(long)).toThrow(`Other users can open ${folder}`);
    },
  );

  test("a build without a relay registers nothing", async () => {
    const { hosts, options } = fixture();
    const setup = setUpClipper({ ...options, relaySource: null });
    expect(setup.relay).toBeNull();
    expect(await setup.register()).toEqual([]);
    expect(existsSync(join(hosts, `${CLIPPER_NATIVE_HOST}.json`))).toBe(false);
  });

  test("the folder list for the relay is written when it changes", () => {
    const { options } = fixture();
    const setup = setUpClipper(options);
    const path = join(setup.dir, "destinations.json");
    setup.writeCached({ locked: false, folders: [] });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ locked: false, folders: [] });
    const written = statSync(path).mtimeMs;
    setup.writeCached({ locked: false, folders: [] });
    expect(statSync(path).mtimeMs).toBe(written);
  });
});
