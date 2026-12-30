import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import {
  checkManifest,
  checkSpecifier,
  extractImports,
  packageName,
  PORTABLE_CORE,
  TEST_SUPPORT,
} from "./check-boundaries.ts";
import type { PackageInfo } from "./check-boundaries.ts";

const clientRoot = "/repo/client";

function pkg(name: string, dir: string, kind: PackageInfo["kind"] = "package"): PackageInfo {
  return { name, kind, dir: `${clientRoot}/${dir}` };
}

const store = pkg("@lydie/store", "packages/store");
const ui = pkg("@lydie/ui", "packages/ui");
const plugin = pkg("@lydie/plugin-document-tree", "plugins/document-tree", "plugin");

function rules(p: PackageInfo, file: string, source: string) {
  const path = `${p.dir}/${file}`;
  return extractImports(source).flatMap((s) =>
    checkSpecifier({ clientRoot, pkg: p }, path, s).map((v) => v.rule),
  );
}

describe("extractImports", () => {
  it("finds static, side-effect, type, re-export, dynamic and require imports", () => {
    const source = `
      import a from "a";
      import type { B } from 'b';
      import {
        c,
        d,
      } from "c";
      import "side-effect";
      export * from "./re-export.ts";
      const e = await import("e");
      const f = require("f");
      // import nope from "commented-out";
      /* import nope2 from "block-comment"; */
    `;
    expect(extractImports(source).sort()).toEqual(
      ["./re-export.ts", "a", "b", "c", "e", "f", "side-effect"].sort(),
    );
  });

  it("does not read the word import at the end of a string as an import", () => {
    const source = `
      const keywords = ["import", "export"];
      const name = "Markdown import";
      import "./styles.css";
    `;
    expect(extractImports(source)).toEqual(["./styles.css"]);
  });

  it("maps specifiers to package names", () => {
    expect(packageName("@lydie/plugin-api/views")).toBe("@lydie/plugin-api");
    expect(packageName("react/jsx-runtime")).toBe("react");
  });
});

describe("rule a: nothing outside client/", () => {
  it("rejects relative imports escaping client/ and @lydie-core packages", () => {
    expect(
      rules(store, "src/index.ts", `import x from "../../../../services/api/src/index.ts";`),
    ).toEqual(["a"]);
    expect(rules(store, "src/index.ts", `import { api } from "@lydie-core/api";`)).toEqual(["a"]);
  });

  it("allows relative imports inside client/", () => {
    expect(rules(store, "src/index.ts", `import { x } from "./x.ts";`)).toEqual([]);
  });

  it("rejects manifests that reach outside client/", () => {
    const violations = checkManifest({ clientRoot, pkg: store }, `${store.dir}/package.json`, {
      dependencies: { "@lydie-core/api": "workspace:*", outside: "file:../../../shared" },
    });
    expect(violations.map((v) => v.rule)).toEqual(["a", "a"]);
  });
});

describe("rule e: Plume's packages stand on their own", () => {
  const plume = pkg("@lydie/plume", "packages/plume");
  const yjs = pkg("@lydie/plume-yjs", "packages/plume-yjs");

  it("allows each other, ProseMirror and Yjs, and tools outside what ships", () => {
    const source = `
      import { Schema } from "prosemirror-model";
      import * as Y from "yjs";
      import { Session } from "@lydie/plume";
      import { view } from "../../plume/test/view";
    `;
    expect(rules(yjs, "src/index.ts", source)).toEqual([]);
    expect(rules(yjs, "src/a.test.ts", `import { test } from "bun:test";`)).toEqual([]);
    expect(rules(plume, "demo/replay.ts", `import { chromium } from "playwright";`)).toEqual([]);
  });

  it("rejects Lydie's packages, tests included, by name or by path", () => {
    expect(rules(plume, "src/a.test.ts", `import { parse } from "@lydie/markdown";`)).toEqual([
      "e",
    ]);
    expect(rules(plume, "test/a.ts", `import x from "../../markdown/src/schema";`)).toEqual(["e"]);
    expect(rules(plume, "demo/a.ts", `import x from "@lydie/plume-lydie";`)).toEqual(["e"]);
  });

  it("rejects tools and other libraries in what ships", () => {
    expect(rules(plume, "src/a.ts", `import { join } from "node:path";`)).toEqual(["e"]);
    expect(rules(plume, "src/a.ts", `import { Editor } from "@tiptap/core";`)).toEqual(["e"]);
  });
});

describe("rule f: the shared core names no platform", () => {
  const bridge = pkg("@lydie/bridge-fs", "packages/bridge-fs");

  it("rejects Node, Bun and native drivers in the core", () => {
    for (const name of ["node:crypto", "crypto", "bun:sqlite", "better-sqlite3", "@powersync/node"])
      expect(rules(store, "src/ports.ts", `import x from "${name}";`)).toEqual(["f"]);
    expect(rules(bridge, "src/serve.ts", `import { randomUUID } from "node:crypto";`)).toEqual([
      "f",
    ]);
  });

  it("allows them in the named driver files and in tests, and portable libraries anywhere", () => {
    const source = `import { readFile } from "node:fs/promises";`;
    expect(rules(store, "src/node.ts", source)).toEqual([]);
    expect(rules(bridge, "src/node-files.ts", source)).toEqual([]);
    expect(rules(store, "src/ports.test.ts", source)).toEqual([]);
    expect(rules(store, "src/test-utils.ts", source)).toEqual([]);
    expect(rules(store, "src/ports.ts", `import type { X } from "@powersync/common";`)).toEqual([]);
  });
});

describe("the portable check of the core", () => {
  const root = join(import.meta.dir, "..");
  for (const [name, drivers] of Object.entries(PORTABLE_CORE))
    it(`${name} leaves out its drivers and nothing else`, async () => {
      const dir = join(root, "packages", name.slice("@lydie/".length));
      const config = await Bun.file(join(dir, "tsconfig.portable.json")).json();
      const left = (config.exclude as string[]).filter((path) => path !== "src/**/*.test.ts");
      expect(left.filter((path) => !TEST_SUPPORT.test(path)).sort()).toEqual([...drivers].sort());
      expect(config.include).toContain("src");
      expect(config.include).toContain("../runtime/host");
      const { scripts } = await Bun.file(join(dir, "package.json")).json();
      expect(scripts.typecheck).toContain("-p tsconfig.portable.json");
    });
});

describe("the portable check of the app's backend", () => {
  const read = (path: string) => Bun.file(join(import.meta.dir, "../packages", path)).json();
  it("has the plugins' data and the backend, as a page does not", async () => {
    expect((await read("plugin-api/tsconfig.portable.json")).include).toContain("src/core.ts");
    const { include, exclude } = await read("app/tsconfig.portable.json");
    expect(include).toContain("src/backend");
    expect(exclude).toEqual(["src/**/*.test.ts", "src/backend/index.ts", "src/backend/page.ts"]);
    for (const name of ["plugin-api", "app"])
      expect((await read(`${name}/package.json`)).scripts.typecheck).toContain(
        "-p tsconfig.portable.json",
      );
  });
});

describe("rule b: internal dependency table", () => {
  it("allows dependencies listed in the table", () => {
    expect(rules(store, "src/index.ts", `import { op } from "@lydie/contract";`)).toEqual([]);
  });

  it("rejects dependencies not listed in the table", () => {
    expect(rules(store, "src/index.ts", `import { App } from "@lydie/app";`)).toEqual(["b"]);
    const violations = checkManifest({ clientRoot, pkg: ui }, `${ui.dir}/package.json`, {
      dependencies: { "@lydie/store": "workspace:*" },
    });
    expect(violations.map((v) => v.rule)).toEqual(["b"]);
  });

  it("keeps the editor in the host's tests", () => {
    const host = pkg("@lydie/host", "packages/host");
    const source = `import { getLydieSchema } from "@lydie/editor/schema";`;
    expect(rules(host, "src/session.ts", source)).toEqual(["b"]);
    expect(rules(host, "src/session.test.ts", source)).toEqual([]);
    expect(rules(host, "test/phone.ts", source)).toEqual([]);
    expect(rules(host, "src/session.ts", `import { app } from "electron";`)).toEqual(["f"]);
  });

  it("keeps the editors in the sync simulator", () => {
    const sync = pkg("@lydie/sync", "packages/sync");
    for (const from of ["@lydie/editor/shared-content", "@lydie/plume", "@lydie/plume-yjs"]) {
      const source = `import * as editor from "${from}";`;
      expect(rules(sync, "src/collab/collab.ts", source)).toEqual(["b"]);
      expect(rules(sync, "simulation/typist.ts", source)).toEqual([]);
    }
  });

  it("rejects packages missing from the table", () => {
    const unknown = pkg("@lydie/mystery", "packages/mystery");
    expect(rules(unknown, "src/index.ts", `import "@lydie/contract";`)).toEqual(["b"]);
  });
});

describe("rule c: plugins import only the plugin API", () => {
  it("allows the plugin API, react and files inside the plugin", () => {
    const source = `
      import { definePlugin } from "@lydie/plugin-api";
      import { useState } from "react";
      import { jsx } from "react/jsx-runtime";
      import { Tree } from "./Tree.tsx";
    `;
    expect(rules(plugin, "src/index.ts", source)).toEqual([]);
  });

  it("rejects other packages and files outside the plugin", () => {
    expect(rules(plugin, "src/index.ts", `import { Button } from "@lydie/ui";`)).toEqual(["c"]);
    expect(rules(plugin, "src/index.ts", `import x from "../../editor-view/src/x.ts";`)).toEqual([
      "c",
    ]);
  });

  it("lets plugin test files use bun:test", () => {
    expect(rules(plugin, "src/tree.test.ts", `import { it } from "bun:test";`)).toEqual([]);
    expect(rules(plugin, "src/tree.ts", `import { it } from "bun:test";`)).toEqual(["c"]);
  });
});

describe("rule d: UI never touches the filesystem or SQL", () => {
  it("rejects node, fs, sqlite and powersync imports in ui", () => {
    expect(rules(ui, "src/a.ts", `import { readFile } from "node:fs/promises";`)).toEqual(["d"]);
    expect(rules(ui, "src/a.ts", `import fs from "fs";`)).toEqual(["d"]);
    expect(rules(ui, "src/a.ts", `import Database from "better-sqlite3";`)).toEqual(["d"]);
    expect(rules(ui, "src/a.ts", `import { PowerSyncDatabase } from "@powersync/web";`)).toEqual([
      "d",
    ]);
    expect(rules(ui, "src/a.ts", `import sqlite from "@sqlite.org/sqlite-wasm";`)).toEqual(["d"]);
  });

  it("does not apply to non-UI packages", () => {
    expect(
      rules(store, "src/web.ts", `import { PowerSyncDatabase } from "@powersync/web";`),
    ).toEqual([]);
  });

  it("reports both c and d for a plugin touching the filesystem", () => {
    expect(rules(plugin, "src/a.ts", `import fs from "node:fs";`).sort()).toEqual(["c", "d"]);
  });
});
