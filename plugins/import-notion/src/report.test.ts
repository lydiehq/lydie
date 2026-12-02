import { describe, expect, test } from "bun:test";

import { enc, entries, files, HOME, ID, page, prop } from "../test/small-export.ts";
import { inspectNotionExport, propertyFate, reportFromEntries } from "./report.ts";
import type { HtmlReport } from "./report.ts";

const html = async (source: Record<string, string>) => {
  const report = await reportFromEntries(entries(source));
  expect(report.format).toBe("html");
  return report as HtmlReport;
};

describe("an HTML export", () => {
  test("counts, databases and what becomes of each property", async () => {
    const report = await html(files);
    expect(report).toMatchObject({ pages: 2, rows: 3, depth: 3, missingFiles: 0, unreadable: [] });
    expect(report.files).toEqual({ count: 2, bytes: 6, refused: [], refusedInCloud: [] });
    const [tasks, projects] = report.databases;
    expect(tasks).toMatchObject({ title: "Tasks", path: ["Home"], rows: 2, inline: true });
    expect(tasks!.properties.map((p) => [p.name, p.notionType, p.type, p.fate, p.filled])).toEqual([
      ["Status", "status", "status", "kept", 2],
      ["Points", "number", "number", "kept", 0],
      ["Project", "relation", "relation", "oneWay", 1],
      ["Due", "date", "date", "kept", 1],
      ["Score", "formula", "number", "results", 2],
      ["Spec", "file", "files", "kept", 1],
    ]);
    expect(tasks!.properties[2]!.relatedTo).toBe("Projects");
    expect(projects).toMatchObject({ title: "Projects", path: [], rows: 1, inline: false });
  });

  test("what is left out or points outside the export", async () => {
    const long = "A title that goes on for longer than a file name may be in an export";
    const other = "abcdefabcdefabcdefabcdefabcdefab";
    const report = await html({
      [`${HOME}.html`]: page(
        "Home",
        `<div class="page-body"><p><a href="https://www.notion.so/Elsewhere-${other}">Elsewhere</a> <a href="https://www.notion.so/${ID.plan}?pvs=4">Plan</a></p><figure class="image"><img src="${enc(`${HOME}/gone.png`)}"/></figure><div class="collection-content"><table class="collection-content"><thead><tr><th>Name</th></tr></thead><tbody><tr><td class="cell-title"><a href="${enc(`Other ${other}/Row ${ID.ship}.html`)}">Row</a></td></tr></tbody></table></div></div>`,
      ),
      [`${HOME}/${long.slice(0, 45)} ${ID.plan}.html`]: page(long, '<div class="page-body"></div>'),
      [`${HOME}/Same ${ID.write}.html`]: page("Same", '<div class="page-body"></div>'),
      [`${HOME}/Same ${ID.ship}.html`]: page("Same", '<div class="page-body"></div>'),
      [`${HOME}/setup.exe`]: "x",
      [`${HOME}/logo.svg`]: "<svg/>",
      [`${HOME}/${"deep/".repeat(50)}note.pdf`]: "x",
    });
    expect(report).toMatchObject({ linksOutside: 1, viewsOutside: 1, missingFiles: 1 });
    expect(report.files).toMatchObject({
      count: 3,
      refused: ["setup.exe"],
      refusedInCloud: ["logo.svg"],
    });
    expect(report.names).toMatchObject({ cut: 1, sameTitle: 2, overWindowsLimit: 1 });
  });

  test("properties with no equivalent", async () => {
    const dir = `Log ${ID.tasks}`;
    const report = await html({
      [`${dir}/One ${ID.ship}.html`]: page(
        "One",
        '<div class="page-body"></div>',
        `<table class="properties"><tbody>${prop("person", "Owner", '<span class="user">Maya</span>')}${prop("created_time", "Created", "<time>@March 1, 2024</time>")}${prop("relation", "Client", '<a href="https://www.notion.so/abcdefabcdefabcdefabcdefabcdefab">Acme</a>')}${prop("verification", "Verified", "Yes")}${prop("formula", "Late", '<div class="checkbox checkbox-off"></div>')}${prop("button", "Go", "")}</tbody></table>`,
      ),
    });
    expect(report.databases[0]!.properties.map((p) => [p.name, p.type, p.fate])).toEqual([
      ["Owner", "multiSelect", "names"],
      ["Created", "date", "snapshot"],
      ["Client", "text", "titles"],
      ["Verified", "text", "text"],
      ["Late", "checkbox", "results"],
      ["Go", null, "dropped"],
    ]);
    // An unchecked box is a value.
    expect(report.databases[0]!.properties.find((p) => p.name === "Late")!.filled).toBe(1);
    expect(propertyFate("rollup")).toBe("results");
  });

  test("Notion's own export, from its zip", async () => {
    const path = new URL("../test/fixtures/notion-testspace.zip", import.meta.url);
    const file = new File([await Bun.file(path).arrayBuffer()], "notion-testspace.zip");
    const labels = new Set<string>();
    const report = (await inspectNotionExport([file], {
      onProgress: (p) => p.label && labels.add(p.label),
    })) as HtmlReport;
    expect([...labels]).toEqual(["Opening the export", "Reading pages"]);
    expect(report).toMatchObject({ format: "html", pages: 4, rows: 0, depth: 2, databases: [] });
    expect(report.files.count).toBe(5);
    expect(Object.fromEntries(report.blocks.map((b) => [b.kind, b.count]))).toEqual({
      callout: 13,
      toggle: 4,
      toDo: 1,
      equation: 23,
      code: 3,
      bookmark: 1,
      embed: 1,
      webImage: 1,
      tableOfContents: 1,
      textColor: 3,
      backgroundColor: 3,
    });
  });
});

describe("other exports", () => {
  test("Markdown & CSV: what is there, and columns without types", async () => {
    const report = await reportFromEntries(
      entries({
        [`Home ${ID.home}.md`]: "# Home",
        [`Home ${ID.home}/Tasks ${ID.tasks}.csv`]: "Name,Status\nShip,Done",
        [`Home ${ID.home}/Tasks ${ID.tasks}_all.csv`]:
          '﻿Name,Status,"Size, in ""points"""\r\nShip,Done,3',
        [`Home ${ID.home}/Tasks ${ID.tasks}/Ship ${ID.ship}.md`]: "# Ship",
        [`Home ${ID.home}/cat.jpg`]: "jpg",
      }),
    );
    expect(report).toEqual({
      format: "markdown",
      pages: 2,
      databases: [{ title: "Tasks", columns: ["Name", "Status", 'Size, in "points"'] }],
      files: { count: 1, bytes: 3 },
    });
  });

  test("not an export of pages", async () => {
    const pdf = await reportFromEntries(entries({ [`Home ${ID.home}.pdf`]: "pdf" }));
    expect(pdf).toEqual({ format: "unknown", pdf: true, files: 1 });
    const other = await reportFromEntries(entries({ "notes/a.md": "# A", "b.html": "<p>" }));
    expect(other).toEqual({ format: "unknown", pdf: false, files: 2 });
  });
});

test("a stopped report throws", async () => {
  const signal = AbortSignal.abort();
  await expect(reportFromEntries(entries(files), { signal })).rejects.toThrow("stopped");
});
