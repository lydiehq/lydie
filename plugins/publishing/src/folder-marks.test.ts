import { afterEach, expect, test } from "bun:test";

import { useDocumentMark } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { Publication } from "@lydie/plugin-api/hosted";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

import { folderMarks, pageMarks, refreshFolderMarks, watchFolderMarks } from "./folder-marks.ts";

const publication = (patch: Partial<Publication>) =>
  ({
    documentId: "01JDOC00000000000000000000",
    connector: "github",
    folder: false,
    items: [],
    ...patch,
  }) as Publication;

const items = (...ids: string[]) =>
  ids.map((documentId) => ({ documentId })) as Publication["items"];

test("a connected folder's pages are marked, not its root or other publications' pages", () => {
  const marks = pageMarks([
    publication({ documentId: "a", folder: true, items: items("a", "a1", "a2") }),
    publication({ documentId: "b", items: items("b1") }),
  ]);
  expect([...marks.keys()]).toEqual(["a1", "a2"]);
  expect(marks.get("a1")).toEqual({ connector: "github", label: "Connected to GitHub" });
});

test("only connected folders get a mark, named after their destination", () => {
  const marks = folderMarks([
    publication({ documentId: "a", folder: true }),
    publication({ documentId: "b" }),
    publication({ documentId: "c", folder: true, connector: "gitea" }),
  ]);
  expect([...marks]).toEqual([
    ["a", { connector: "github", label: "Connected to GitHub" }],
    ["c", { connector: "gitea", label: "Connected to gitea" }],
  ]);
});

function Probe({ id }: { id: string }) {
  return createElement("i", null, useDocumentMark(id)?.label ?? "none");
}
const shown = (id: string) => renderToString(createElement(Probe, { id }));

let stop = () => {};
afterEach(() => {
  stop();
  delete (globalThis as { window?: unknown }).window;
});

test("an older refresh answering last does not replace the newer marks", async () => {
  (globalThis as { window?: unknown }).window = new EventTarget();
  const replies: ((value: { publications: Publication[] }) => void)[] = [];
  const app = {
    workspace: { workspaceId: "w" },
    services: {
      account: {
        scope: { kind: "hosted" },
        state: { get: () => ({ status: "signed-in" }), subscribe: () => () => {} },
        call: () => new Promise((resolve) => replies.push(resolve)),
      },
    },
  } as unknown as AppApi;
  stop = watchFolderMarks(app);
  refreshFolderMarks();
  expect(replies).toHaveLength(2);
  replies[1]!({ publications: [publication({ documentId: "new", folder: true })] });
  await Promise.resolve();
  replies[0]!({ publications: [publication({ documentId: "old", folder: true })] });
  await Promise.resolve();
  expect(shown("new")).toContain("Connected to GitHub");
  expect(shown("old")).toContain("none");
});
