import { describe, expect, test } from "bun:test";

import { importFileRef } from "./plan.ts";
import type { ImportFile, ImportPlan } from "./plan.ts";
import { skipUnattachable } from "./skip.ts";

const file = (id: string, name: string, contentType: string): ImportFile => ({
  id,
  name,
  contentType,
  pageId: null,
  size: 1,
  read: async () => new Uint8Array([1]),
});

// A Windows folder, as in the report: screenshots, a shortcut, a script and the folder's settings.
function windowsFolder(): ImportPlan {
  return {
    rootTitle: "Desktop",
    pages: [
      {
        id: "p1",
        parentId: null,
        title: "Notes",
        markdown: `![[${importFileRef("png")}]]\n\n![[${importFileRef("lnk")}]]\n`,
        properties: { cover: importFileRef("lnk") },
        values: { files: [importFileRef("png"), importFileRef("ps1")] },
      },
    ],
    files: [
      file("png", "Screenshot.png", "image/png"),
      file("lnk", "Worker.lnk", "application/octet-stream"),
      file("ps1", "SetupStoragePreferences.ps1", "application/octet-stream"),
      file("ini", "desktop.ini", "application/octet-stream"),
      file("bin", "data.bin", "application/octet-stream"),
    ],
    warnings: [{ message: "earlier" }],
  };
}

describe("skipUnattachable", () => {
  test("a cloud workspace: one warning naming what it cannot take, OS junk left out silently", () => {
    const plan = skipUnattachable(windowsFolder(), { hosted: true });
    expect(plan.files.map((f) => f.name)).toEqual(["Screenshot.png"]);
    expect(plan.warnings).toEqual([
      {
        message:
          "Skipped 3 files Lydie can't attach: Worker.lnk, SetupStoragePreferences.ps1, data.bin",
      },
      { message: "earlier" },
    ]);
    const page = plan.pages[0]!;
    // The embed keeps the file's name, as a missing file; the kept one is still a placeholder.
    expect(page.markdown).toBe(`![[${importFileRef("png")}]]\n\n![[Worker.lnk]]\n`);
    expect(page.properties).toEqual({});
    expect(page.values).toEqual({ files: [importFileRef("png")] });
  });

  test("a folder workspace keeps other types, but not shortcuts and scripts", () => {
    const plan = skipUnattachable(windowsFolder(), { hosted: false });
    expect(plan.files.map((f) => f.name)).toEqual(["Screenshot.png", "data.bin"]);
    expect(plan.warnings[0]!.message).toBe(
      "Skipped 2 files Lydie can't attach: Worker.lnk, SetupStoragePreferences.ps1",
    );
  });

  test("nothing to skip: the same plan, so a second pass adds no warning", () => {
    const once = skipUnattachable(windowsFolder(), { hosted: true });
    expect(skipUnattachable(once, { hosted: true })).toBe(once);
  });
});
