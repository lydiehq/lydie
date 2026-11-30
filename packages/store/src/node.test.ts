import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore, unpackedAsar } from "./node.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("unpackedAsar maps files inside app.asar to app.asar.unpacked", () => {
  expect(
    unpackedAsar(new URL("file:///A/Lydie.app/Contents/Resources/app.asar/node_modules/x/w.js"))
      .href,
  ).toBe("file:///A/Lydie.app/Contents/Resources/app.asar.unpacked/node_modules/x/w.js");
  expect(unpackedAsar(new URL("file:///repo/node_modules/x/w.js")).href).toBe(
    "file:///repo/node_modules/x/w.js",
  );
});

test("unpackedAsar maps Windows file URLs and paths", () => {
  expect(
    unpackedAsar(
      new URL(
        "file:///C:/Users/a/AppData/Local/Programs/Lydie/resources/app.asar/node_modules/w.js",
      ),
    ).href,
  ).toBe(
    "file:///C:/Users/a/AppData/Local/Programs/Lydie/resources/app.asar.unpacked/node_modules/w.js",
  );
  // WHATWG URLs turn a file URL's backslashes into slashes.
  expect(
    unpackedAsar(new URL("file:///C:\\Lydie\\resources\\app.asar\\node_modules\\w.js")).href,
  ).toBe("file:///C:/Lydie/resources/app.asar.unpacked/node_modules/w.js");
  expect(unpackedAsar("C:\\Lydie\\resources\\app.asar\\node_modules\\w.js")).toBe(
    "C:\\Lydie\\resources\\app.asar.unpacked\\node_modules\\w.js",
  );
  expect(unpackedAsar("/opt/Lydie/resources/app.asar/node_modules/w.js")).toBe(
    "/opt/Lydie/resources/app.asar.unpacked/node_modules/w.js",
  );
  // Already unpacked, or only a name that starts the same: unchanged.
  for (const path of [
    "C:\\Lydie\\resources\\app.asar.unpacked\\w.js",
    "/opt/Lydie/app.asarx/w.js",
    "/opt/Lydie/resources/app.asar",
  ]) {
    expect(unpackedAsar(path)).toBe(path);
  }
});

test("workerUrl decides where PowerSync's worker is loaded from", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-store-worker-"));
  dirs.push(dir);
  const seen: string[] = [];
  const store = await openNodeStore({
    path: join(dir, "db.sqlite"),
    workerUrl: (url) => {
      seen.push(url.href);
      return url;
    },
  });
  try {
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((u) => u.endsWith("/DefaultWorker.js"))).toBe(true);
    expect(await store.listTree("ws")).toEqual([]);
  } finally {
    await store.close();
  }
});
