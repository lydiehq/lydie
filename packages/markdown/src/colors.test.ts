import { describe, expect, test } from "bun:test";

import { COLORS } from "./colors";
import { serialize } from "./index";
import { parse } from "./parse";
import { schema } from "./schema";

type Run = [text: string, marks: string];

// Each inline node of the first block as its text and its marks, `type:color` for coloured ones.
function runs(source: string): Run[] {
  const out: Run[] = [];
  parse(source).doc.firstChild!.forEach((node) => {
    const marks = node.marks
      .map((m) => (m.attrs.color ? `${m.type.name}:${String(m.attrs.color)}` : m.type.name))
      .join(",");
    out.push([node.isText ? node.text! : `{${String(node.attrs.source)}}`, marks]);
  });
  return out;
}

function roundTrips(source: string) {
  const doc = parse(source).doc;
  const written = serialize(doc).trimEnd();
  expect(written).toBe(source);
  expect(parse(written).doc.eq(doc)).toBe(true);
}

const EMOJI: Record<string, string> = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
};

describe("highlight colours", () => {
  test("the plain highlight has no colour", () => {
    expect(runs("==x==")).toEqual([["x", "highlight"]]);
    roundTrips("==x==");
  });

  for (const [color, emoji] of Object.entries(EMOJI)) {
    test(`${color} is Obsidian's ${emoji}`, () => {
      expect(runs(`a ==${emoji}x y== b`)).toEqual([
        ["a ", ""],
        ["x y", `highlight:${color}`],
        [" b", ""],
      ]);
      roundTrips(`a ==${emoji}x y== b`);
    });
  }

  for (const color of ["gray", "brown", "pink"]) {
    test(`${color} is a mark tag`, () => {
      const source = `a <mark style="background-color: ${color}">x</mark> b`;
      expect(runs(source)).toEqual([
        ["a ", ""],
        ["x", `highlight:${color}`],
        [" b", ""],
      ]);
      roundTrips(source);
    });
  }

  test("only the six emoji count, and only the first", () => {
    expect(runs("==😀x==")).toEqual([["😀x", "highlight"]]);
    expect(runs("==🟤x==")).toEqual([["🟤x", "highlight"]]);
    expect(runs("==🔴🟢x==")).toEqual([["🟢x", "highlight:red"]]);
    expect(runs("==x🔴==")).toEqual([["x🔴", "highlight"]]);
  });

  test("an emoji with nothing or whitespace after it is text", () => {
    expect(runs("==🔴==")).toEqual([["🔴", "highlight"]]);
    expect(runs("==🔴 x==")).toEqual([["🔴 x", "highlight"]]);
    expect(runs("==🔴\nx==")).toEqual([["🔴\nx", "highlight"]]);
  });

  test("an emoji followed by other markup still colours", () => {
    expect(runs("==🔴**x**==")).toEqual([["x", "bold,highlight:red"]]);
    const written = serialize(parse("==🔴**x**==").doc);
    expect(written).toBe("**==🔴x==**\n");
    expect(runs(written)).toEqual([["x", "bold,highlight:red"]]);
  });

  test("a plain highlight that starts with a colour emoji is written with a character reference", () => {
    const doc = parse("==🔴 x==").doc;
    expect(serialize(doc)).toBe("==&#x1F534; x==\n");
    expect(parse("==&#x1F534; x==").doc.eq(doc)).toBe(true);
    const paragraph = schema.nodes.paragraph.create(null, [
      schema.text("🟢go", [schema.marks.highlight.create()]),
    ]);
    const written = serialize(schema.nodes.doc.create(null, paragraph));
    expect(written).toBe("==&#x1F7E2;go==\n");
    expect(runs(written)).toEqual([["🟢go", "highlight"]]);
  });

  test("a tag form for a colour that has an emoji stays raw", () => {
    expect(runs('<mark style="background-color: red">x</mark>')).toEqual([
      ['{<mark style="background-color: red">}', ""],
      ["x", ""],
      ["{</mark>}", ""],
    ]);
  });
});

describe("text colours", () => {
  for (const color of COLORS) {
    test(color, () => {
      const source = `a <span style="color: ${color}">x y</span> b`;
      expect(runs(source)).toEqual([
        ["a ", ""],
        ["x y", `textColor:${color}`],
        [" b", ""],
      ]);
      roundTrips(source);
    });
  }

  test("any other spelling stays raw", () => {
    for (const source of [
      '<span style="color:red">x</span>',
      '<span style="color: red;">x</span>',
      "<span style='color: red'>x</span>",
      '<span style="color: Red">x</span>',
      '<span style="color: teal">x</span>',
      '<span color="red">x</span>',
      '<SPAN style="color: red">x</SPAN>',
    ]) {
      expect(runs(source).every(([, marks]) => marks === "")).toBe(true);
    }
  });

  test("whitespace just inside, an unclosed tag or a nested span keeps it raw", () => {
    expect(runs('<span style="color: red"> x</span>')[0]).toEqual([
      '{<span style="color: red">}',
      "",
    ]);
    expect(runs('<span style="color: red">x </span>')[0]).toEqual([
      '{<span style="color: red">}',
      "",
    ]);
    expect(runs('<span style="color: red">x')).toEqual([
      ['{<span style="color: red">}', ""],
      ["x", ""],
    ]);
    expect(runs('<span style="color: red">a <span>b</span></span>')[0]).toEqual([
      '{<span style="color: red">}',
      "",
    ]);
    expect(runs('<span style="color: red">a <span style="color: blue">b</span></span>')).toEqual([
      ['{<span style="color: red">}', ""],
      ["a ", ""],
      ["b", "textColor:blue"],
      ["{</span>}", ""],
    ]);
  });

  test("a tag pairs only with a closing tag among its siblings", () => {
    expect(runs('**<span style="color: red">x**</span>')).toEqual([
      ['{<span style="color: red">}', "bold"],
      ["x", "bold"],
      ["{</span>}", ""],
    ]);
  });
});

describe("combinations", () => {
  test("text colour and highlight on the same text", () => {
    expect(runs('<span style="color: red">==🔵x==</span>')).toEqual([
      ["x", "highlight:blue,textColor:red"],
    ]);
    expect(runs('==🔵<span style="color: red">x</span>==')).toEqual([
      ["x", "highlight:blue,textColor:red"],
    ]);
    // Equally long marks: the tag outside.
    expect(serialize(parse('==🔵<span style="color: red">x</span>==').doc)).toBe(
      '<span style="color: red">==🔵x==</span>\n',
    );
  });

  test("bold, links and partial overlaps", () => {
    roundTrips('<span style="color: red">**bold** and [link](https://x.com)</span>');
    roundTrips('a<span style="color: red">**b**</span>c');
    roundTrips('<span style="color: red">a **b</span> c**');
    roundTrips('[<span style="color: red">x</span> y](https://x.com)');
    roundTrips('<span style="color: red">x ==🟢y==</span> ==🟢z==');
  });

  test("an overlap is written as nested runs", () => {
    const red = schema.marks.textColor.create({ color: "red" });
    const blue = schema.marks.highlight.create({ color: "blue" });
    const doc = schema.nodes.doc.create(
      null,
      schema.nodes.paragraph.create(null, [
        schema.text("a", [red]),
        schema.text("b", [blue, red]),
        schema.text("c", [blue]),
      ]),
    );
    const written = serialize(doc);
    expect(written).toBe('<span style="color: red">a==🔵b==</span>==🔵c==\n');
    expect(parse(written).doc.eq(doc)).toBe(true);
  });

  test("a colour the format has no form for is dropped on save", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a", marks: [{ type: "textColor", attrs: { color: "teal" } }] },
            { type: "text", text: "b", marks: [{ type: "highlight", attrs: { color: "#ff0" } }] },
          ],
        },
      ],
    };
    expect(serialize(doc)).toBe("a==b==\n");
  });
});
