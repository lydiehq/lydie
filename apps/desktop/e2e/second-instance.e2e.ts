// Starting Lydie again while it runs: the new process hands its command line to the running one
// (`second-instance`) and quits. A plain folder path (what Explorer's "Open with" and Linux file
// managers pass) opens that folder, `--new-window` (the Windows jump list) a new window, and a
// plain start opens nothing new. Loads apps/web/.e2e/desktop (LYDIE_WEB_DIST), built by the desktop
// `test:e2e` script.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { Platform, WorkspaceScope } from "@lydie/platform";
import { _electron as electron } from "playwright-core";
import type { ElectronApplication } from "playwright-core";

import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";
import { startAgain } from "./start-again.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const webDist = resolve(import.meta.dirname, "../../web/.e2e/desktop");

let base: string;
let env: Record<string, string>;
let app: ElectronApplication | null = null;

async function scopes(): Promise<WorkspaceScope[]> {
  const pages = app?.windows() ?? [];
  return Promise.all(
    pages.map(
      (page) =>
        page
          .evaluate(() => (window as unknown as { lydiePlatform: Platform }).lydiePlatform.scope)
          .catch(() => ({ kind: "none" as const })) as Promise<WorkspaceScope>,
    ),
  );
}

const windowCount = () =>
  app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

if (!existsSync(join(webDist, "index.html")))
  throw new Error("No web build: run `bun run test:e2e`, which makes it");

describe("a second instance", () => {
  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-second-")));
    for (const name of ["alpha", "beta"]) {
      await mkdir(join(base, name), { recursive: true });
      await writeFile(join(base, name, "Note.md"), `In ${name}.\n`);
    }
    env = launchEnv({ LYDIE_USER_DATA: join(base, "user-data"), LYDIE_WEB_DIST: webDist });
    app = await electron.launch({
      executablePath: electronBinary,
      args: [mainScript, `--open-folder=${join(base, "alpha")}`],
      env,
    });
    await (await app.firstWindow()).getByTestId("app-shell").waitFor({ timeout: 30_000 });
  });

  afterAll(async () => {
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });

  it("opens a folder passed as a plain path", async () => {
    await startAgain([join(base, "beta")], env);
    const all = await poll(
      scopes,
      (list) => list.some((scope) => scope.kind === "local" && scope.folder.name === "beta"),
      15_000,
    );
    expect(all.filter((scope) => scope.kind === "local").length).toBe(2);
  });

  it("shows a template's dialog for its link", async () => {
    const before = await windowCount();
    await startAgain(["lydie://template/reading-list"], env);
    const shown = async () =>
      Promise.all(
        app!
          .windows()
          .map((page) => page.getByRole("dialog", { name: "Add Reading list" }).count()),
      );
    const counts = await poll(shown, (all) => all.includes(1), 15_000);
    expect(counts.filter((count) => count === 1)).toHaveLength(1);
    expect(await windowCount()).toBe(before);
  });

  it("opens a new window for --new-window, and nothing for a plain start", async () => {
    const before = await windowCount();
    await startAgain(["--new-window"], env);
    expect(await poll(windowCount, (count) => count === before + 1, 15_000)).toBe(before + 1);
    await startAgain([], env);
    // A plain start only brings a window forward.
    await new Promise((wait) => setTimeout(wait, 1000));
    expect(await windowCount()).toBe(before + 1);
  });
});
