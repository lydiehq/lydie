import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";

import type { Core } from "../core-host.ts";
import { openLocalWorkspace } from "../local-workspace.ts";
import { externalUrl, whereLinkGoes } from "./link.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const wiki = (target: string) => ({ kind: "wiki", target, heading: null, blockId: null }) as const;

test("only web, mail and phone links leave the app", () => {
  const of = (href: string) => externalUrl({ kind: "href", href });
  expect(of("https://example.com/a")).toBe("https://example.com/a");
  expect(of("mailto:a@example.com")).toBe("mailto:a@example.com");
  for (const href of ["javascript:alert(1)", "file:///etc/passwd", "Note.md", "app-settings:"]) {
    expect(of(href)).toBeNull();
  }
  expect(externalUrl(wiki("https://a"))).toBeNull();
});

test("a link leads to the page it names, on a hosted page also before the server has indexed it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-link-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  cleanups.push(() => store.close());
  const { workspaceId, runtime } = await openLocalWorkspace(store);
  const make = async (title: string, markdown?: string) =>
    (await runtime.ops.doc.create({ workspaceId, title, ...(markdown ? { markdown } : {}) })).id;
  const trip = await make("Road trip");
  await make("Road trip to Oslo");
  const from = await make("Plans", "See [[Road trip]]\n");
  const local = { store, workspaceId, hosted: null };
  const hosted = { ...local, hosted: {} as Core["hosted"] };
  const to = (core: typeof local | typeof hosted, target: string, page = from) =>
    whereLinkGoes(core, page, wiki(target));
  expect(await to(local, "Road trip")).toEqual({ kind: "page", id: trip });
  // A page whose links nothing here has indexed.
  const fresh = await make("Fresh");
  expect(await to(local, "road trip#Packing", fresh)).toEqual({ kind: "nowhere" });
  expect(await to(hosted, "road trip#Packing", fresh)).toEqual({ kind: "page", id: trip });
  expect(await to(hosted, "Nowhere", fresh)).toEqual({ kind: "nowhere" });
});
