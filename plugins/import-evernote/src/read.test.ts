// Two notebooks as Evernote exports them, one file each, read into a plan.
import { describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";
import { IMPORT_FILE_PREFIX } from "@lydie/plugin-api/import";
import type { ImportPage, ImportReadContext } from "@lydie/plugin-api/import";

import { readEvernoteExport } from "./read.ts";

const PICTURE_BASE64 = "QSBwaWN0dXJlLCBhcyBmYXIgYXMgdGhpcyB0ZXN0IGdvZXMuCg==";
const PICTURE_MD5 = "52af3821572b84a5cdd73f56e5781033";

type Note = { title: string; body: string; extra?: string };

const note = ({ title, body, extra = "" }: Note) =>
  `<note><title>${title}</title><content><![CDATA[<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${body}</en-note>]]></content>${extra}</note>`;

const enex = (name: string, ...notes: Note[]) =>
  new File(
    [
      `<?xml version="1.0" encoding="UTF-8"?>\n<en-export export-date="20230221T101035Z" application="Evernote" version="10.52.8">\n${notes.map(note).join("\n")}\n</en-export>`,
    ],
    name,
  );

const link = (title: string) => `<a href="evernote:///view/1/s1/${title}/${title}/">${title}</a>`;

const WORK = enex(
  "Work.enex",
  {
    title: "Plan",
    body: `<div>See ${link("Budget")}, ${link("Minutes")} and ${link("Gone")}.</div><div><en-media hash="${PICTURE_MD5}" type="image/png"/></div>`,
    extra: `<created>20200528T141404Z</created><updated>20200529T080000Z</updated><tag>Q2</tag><tag>draft</tag><note-attributes><author>Maya</author><source-url>https://example.com/plan</source-url></note-attributes><resource><data encoding="base64">${PICTURE_BASE64}</data><mime>image/png</mime><resource-attributes><file-name>chart.png</file-name></resource-attributes></resource><resource><data encoding="base64">c2Vjb25kIGZpbGU=</data><mime>application/pdf</mime></resource>`,
  },
  { title: "Minutes", body: "<div>First</div>", extra: "<tag>q2</tag>" },
  { title: "Minutes", body: "<div>Second</div>" },
);
const HOME = enex("Home.enex", {
  title: "Budget",
  body: "<div>Rent</div>",
  extra: "<created>20210101T000000Z</created>",
});

function context(): ImportReadContext {
  // The editor's conversion is the host's (tested in @lydie/app); here the prepared HTML shows,
  // with wiki links as the editor writes them.
  const fromHtml = (html: string) =>
    html.replace(
      /<a data-type="wiki-link" data-target="([^"]+)" data-alias="([^"]+)">[^<]*<\/a>/g,
      "[[$1|$2]]",
    );
  const app = { editor: { fromHtml } } as unknown as AppApi;
  return { app, onProgress: () => {}, signal: new AbortController().signal };
}

describe("readEvernoteExport", () => {
  test("notebooks are collections of their notes, with tags, dates, files and links", async () => {
    const plan = await readEvernoteExport([WORK, HOME], context());
    const pages = (title: string) => plan.pages.filter((p) => p.title === title);
    const get = (title: string) => pages(title)[0] as ImportPage;

    expect(plan.rootTitle).toBe("Evernote");
    expect(plan.pages.map((p) => p.title)).toEqual([
      "Work",
      "Plan",
      "Minutes",
      "Minutes",
      "Home",
      "Budget",
    ]);
    expect(get("Work").parentId).toBeNull();
    expect(get("Plan").parentId).toBe(get("Work").id);
    expect(get("Budget").parentId).toBe(get("Home").id);

    const work = get("Work").database!;
    expect(work.properties.map((p) => [p.name, p.type, p.config])).toEqual([
      // "q2" is the tag "Q2" again.
      [
        "Tags",
        "multiSelect",
        {
          options: [
            { name: "Q2", color: "default" },
            { name: "draft", color: "default" },
          ],
        },
      ],
      ["Created", "date", { includeTime: true }],
      ["Updated", "date", { includeTime: true }],
      ["Source", "url", undefined],
    ]);
    const id = (name: string) => work.properties.find((p) => p.name === name)!.id;
    // Bun's tests run in UTC.
    expect(get("Plan").values).toEqual({
      [id("Tags")]: ["Q2", "draft"],
      [id("Created")]: "2020-05-28T14:14",
      [id("Updated")]: "2020-05-29T08:00",
      [id("Source")]: "https://example.com/plan",
    });
    expect(pages("Minutes")[0]!.values).toEqual({ [id("Tags")]: ["Q2"] });
    expect(pages("Minutes")[1]!.values).toBeUndefined();
    expect(get("Home").database!.properties.map((p) => p.name)).toEqual(["Created"]);

    expect(plan.files.map(({ id: _id, read: _read, ...rest }) => rest)).toEqual([
      { name: "chart.png", contentType: "image/png", pageId: get("Plan").id, size: 37 },
      {
        name: "attachment 2.pdf",
        contentType: "application/pdf",
        pageId: get("Plan").id,
        size: 11,
      },
    ]);
    expect(new TextDecoder().decode(await plan.files[1]!.read())).toBe("second file");

    // A note in another notebook is linked; a title two notes have, or none, keeps its address.
    // The file the note does not show comes after its text.
    const [chart, pdf] = plan.files;
    expect(get("Plan").markdown).toBe(
      `<p>See [[lydie-import:${get("Budget").id}|Budget]], [Minutes](evernote:///view/1/s1/Minutes/Minutes/) and [Gone](evernote:///view/1/s1/Gone/Gone/).</p>` +
        `<div data-type="embed" data-target="${IMPORT_FILE_PREFIX}${chart!.id}"></div>` +
        `<div data-type="embed" data-target="${IMPORT_FILE_PREFIX}${pdf!.id}"></div>`,
    );
    expect(plan.warnings).toEqual([
      {
        message:
          "2 links to other notes still open Evernote: an export names a note only by the link's text, and no note, or more than one, has those titles.",
      },
    ]);
  });

  test("an export cut short keeps its whole notes, with a warning", async () => {
    const text = await WORK.text();
    const cut = new File([text.slice(0, text.lastIndexOf("<div>Second"))], "Work.enex");
    const plan = await readEvernoteExport([cut], context());
    expect(plan.pages.map((p) => p.title)).toEqual(["Work", "Plan", "Minutes"]);
    expect(plan.warnings).toContainEqual({
      source: "Work.enex",
      message: "The file ends in the middle of a note. What came before it was imported.",
    });
  });

  test("files that are no export are refused", async () => {
    const html = new File(["<html></html>"], "Notes.enex");
    await expect(readEvernoteExport([html], context())).rejects.toThrow(
      "Notes.enex: This is not an Evernote export.",
    );
    await expect(readEvernoteExport([new File(["x"], "a.zip")], context())).rejects.toThrow(
      "No Evernote export (.enex) was found in what you picked.",
    );
  });
});
