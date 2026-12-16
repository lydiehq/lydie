// An Evernote export read by the importer, converted by the editor and written by `runImport`:
// what a workspace has afterwards.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createEventHub, createLocalBackend, handledOperations } from "@lydie/app/backend";
import { htmlToMarkdown } from "@lydie/editor";
import type { AppApi, ImporterDef, PluginContext } from "@lydie/plugin-api";
import { runImport } from "@lydie/plugin-api/import";
import importEvernotePlugin from "@lydie/plugin-import-evernote";
import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import { openNodeStore } from "@lydie/store/node";

const root = (process.env.TMPDIR ?? process.env.TEMP ?? "/tmp").replace(/[\\/]$/, "");
const cleanup: (() => Promise<void>)[] = [];

// The importer parses a note's body as HTML.
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function open(workspaceId: string) {
  const path = `${root}/lydie-web-${crypto.randomUUID()}.sqlite`;
  const store = await openNodeStore({ path });
  const hub = createEventHub();
  const { blob } = createMemoryPorts();
  const runtime = createRuntime({
    registry: handledOperations(),
    ...store.ports,
    blob,
    events: hub.port,
    actor: { type: "user", id: "u1" },
  });
  const backend = createLocalBackend({
    store,
    runtime,
    blob,
    events: hub,
    info: { workspaceId, persistent: true },
    lingerMs: 0,
  });
  cleanup.push(async () => {
    await backend.close();
    await store.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = Bun.file(path + suffix);
      if (await file.exists()) await file.delete();
    }
  });
  return backend;
}

function evernoteImporter(): ImporterDef {
  let importer: ImporterDef | undefined;
  importEvernotePlugin.activate({
    importers: { register: (def: ImporterDef) => void (importer = def) },
  } as unknown as PluginContext);
  return importer!;
}

// "A picture, as far as this test goes.\n"
const PICTURE_BASE64 = "QSBwaWN0dXJlLCBhcyBmYXIgYXMgdGhpcyB0ZXN0IGdvZXMuCg==";
const PICTURE_MD5 = "52af3821572b84a5cdd73f56e5781033";

const EXPORT = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd">
<en-export export-date="20230221T101035Z" application="Evernote" version="10.52.8">
  <note>
    <title>Plan</title>
    <created>20200528T141404Z</created>
    <updated>20200529T080000Z</updated>
    <tag>Q2</tag>
    <note-attributes><source-url>https://example.com/plan</source-url></note-attributes>
    <content>
      <![CDATA[<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note><div>See <a href="evernote:///view/1/s1/a/a/">Budget</a> and <a href="evernote:///view/1/s1/b/b/">a note that is gone</a>.</div><div><br /></div><ul style="--en-todo:true;"><li style="--en-checked:true;"><div>Book</div></li><li style="--en-checked:false;"><div>Pack</div></li></ul><div><en-media hash="${PICTURE_MD5}" type="image/png" /></div></en-note>      ]]>
    </content>
    <resource>
      <data encoding="base64">
${PICTURE_BASE64}
      </data>
      <mime>image/png</mime>
      <resource-attributes><file-name>chart.png</file-name></resource-attributes>
    </resource>
  </note>
  <note>
    <title>Budget</title>
    <created>20210101T000000Z</created>
    <content><![CDATA[<en-note><div>Rent</div></en-note>]]></content>
  </note>
</en-export>
`;

test("a notebook comes in as a collection with its notes, values, files and links", async () => {
  const W = "01973200-0000-0000-0000-00000000000e";
  const backend = await open(W);
  const plan = await evernoteImporter().read([new File([EXPORT], "Work.enex")], {
    app: { editor: { fromHtml: htmlToMarkdown } } as unknown as AppApi,
    onProgress: () => {},
    signal: new AbortController().signal,
  });
  const result = await runImport({ backend, workspace: backend.info }, plan);
  expect(result.warnings).toHaveLength(1);
  expect(result).toMatchObject({ rootTitle: "Evernote", databases: 1, files: 1, failedFiles: [] });

  const { entries } = await backend.ops.doc.listTree({ workspaceId: W });
  const id = (title: string) => entries.find((e) => e.title === title)!.id;
  const [definition] = await backend.query("database.get", { id: id("Work") });
  expect(
    definition!.properties.map((p) => [p.name, p.type, p.config.options?.map((o) => o.name)]),
  ).toEqual([
    ["Note", "title", undefined],
    ["Tags", "multiSelect", ["Q2"]],
    ["Created", "date", undefined],
    ["Updated", "date", undefined],
    ["Source", "url", undefined],
  ]);

  const rows = await backend.query("doc.children", { workspaceId: W, parentId: id("Work") });
  // Bun's tests run in UTC.
  expect(rows.map((row) => [row.title, row.properties])).toEqual([
    [
      "Plan",
      {
        Tags: ["Q2"],
        Created: "2020-05-28T14:14",
        Updated: "2020-05-29T08:00",
        Source: "https://example.com/plan",
      },
    ],
    ["Budget", { Created: "2021-01-01T00:00" }],
  ]);

  const [plan_] = await backend.query("doc.get", { id: id("Plan"), includeBody: true });
  expect(plan_!.body!.markdown).toBe(
    "See [[Evernote/Work/Budget|Budget]] and [a note that is gone](evernote:///view/1/s1/b/b/).\n\n- [x] Book\n- [ ] Pack\n\n![[chart.png]]\n",
  );
});
