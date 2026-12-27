import { describe, expect, test } from "bun:test";

import { parse, save, serialize } from "./index";

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

const TABLE =
  "| Name | Role | Notes |\n| :-- | --- | --: |\n| Ada | Maths | 1 |\n| Alan | Logic | 2 |";
const SIZED = `:::table{widths="160 auto 240"}\n${TABLE}\n:::`;

const json = (source: string) => parse(source).doc.toJSON() as Json;

function columnWidths(table: Json) {
  return table.content!.map((row) => row.content!.map((cell) => cell.attrs!.colwidth));
}

function setWidths(table: Json, widths: (number | null)[]) {
  for (const row of table.content!) {
    row.content!.forEach((cell, c) => {
      cell.attrs!.colwidth = widths[c] === null ? null : [widths[c]];
    });
  }
}

describe("table column widths", () => {
  test("a sized table reads as a table whose every cell carries its column's width", () => {
    const [table, after] = json(`${SIZED}\n\nAfter\n`).content!;
    expect(table!.type).toBe("table");
    expect(columnWidths(table!)).toEqual([
      [[160], null, [240]],
      [[160], null, [240]],
      [[160], null, [240]],
    ]);
    expect(table!.content![0]!.content![2]!.attrs!.align).toBe("right");
    expect(after!.content![0]!.text).toBe("After");
  });

  test("Markdown -> document -> Markdown is exact with and without widths", () => {
    for (const source of [`${TABLE}\n`, `${SIZED}\n`, `> ${SIZED.replace(/\n/g, "\n> ")}\n`]) {
      expect(serialize(parse(source).doc)).toBe(source);
    }
  });

  test("setting widths wraps the unchanged table, clearing them gives the bare table back", () => {
    const src = `# Team\n\n${TABLE}\n\nEnd\n`;
    const doc = json(src);
    setWidths(doc.content![1]!, [160, null, 240]);
    const sized = save({ original: src, doc });
    expect(sized.verified).toBe(true);
    expect(sized.source).toBe(`# Team\n\n${SIZED}\n\nEnd\n`);

    const back = json(sized.source);
    setWidths(back.content![1]!, [null, null, null]);
    expect(save({ original: sized.source, doc: back }).source).toBe(src);
  });

  test("a column whose cells disagree (a row added in the editor) is saved with one width", () => {
    const src = `${SIZED}\n`;
    const doc = json(src);
    const table = doc.content![0]!;
    const added = structuredClone(table.content![2]!);
    for (const cell of added.content!) cell.attrs!.colwidth = null;
    added.content![1]!.attrs!.colwidth = [90];
    table.content!.push(added);
    const out = save({ original: src, doc });
    expect(out.verified).toBe(true);
    expect(out.source.split("\n")[0]).toBe(':::table{widths="160 90 240"}');
    expect(columnWidths(json(out.source).content![0]!).at(-1)).toEqual([[160], [90], [240]]);
  });

  test("a sized table inside a column layout gets fences the layout's do not close", () => {
    const src = `::::columns\n:::column\nText\n:::\n:::column\n${TABLE}\n:::\n::::\n`;
    const doc = json(src);
    setWidths(doc.content![0]!.content![1]!.content![0]!, [120, 120, null]);
    const out = save({ original: src, doc });
    expect(out.verified).toBe(true);
    const reread = json(out.source).content![0]!;
    expect(reread.type).toBe("columnList");
    expect(columnWidths(reread.content![1]!.content![0]!)[0]).toEqual([[120], [120], null]);
  });

  test("any other shape stays a plain directive, written back as it was", () => {
    for (const source of [
      `:::table{widths="160 240"}\n${TABLE}\n:::\n`,
      `:::table{widths="auto auto auto"}\n${TABLE}\n:::\n`,
      `:::table{widths="160  auto 240"}\n${TABLE}\n:::\n`,
      `:::table{widths="160 auto 240" id="x"}\n${TABLE}\n:::\n`,
      `:::table{widths="160 auto 240"}\n${TABLE}\n\nText\n:::\n`,
    ]) {
      const { doc } = parse(source);
      expect(doc.firstChild!.type.name).toBe("directive");
      expect(save({ original: source, doc }).source).toBe(source);
    }
  });
});
