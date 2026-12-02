import { describe, expect, test } from "bun:test";

import { detectDelimiter, inferColumn, parseDelimited } from "./delimited.ts";

describe("delimited text", () => {
  test("quoted fields, escaped quotes, line breaks inside quotes, CRLF, BOM", () => {
    const text = '﻿Name,Note\r\n"Smith, Jo","said ""hi""\r\nthen left"\r\nAda,\r\n';
    expect(parseDelimited(text, ",")).toEqual([
      ["Name", "Note"],
      ["Smith, Jo", 'said "hi"\r\nthen left'],
      ["Ada", ""],
    ]);
  });

  test("blank lines are skipped, a last line without a break is kept", () => {
    expect(parseDelimited("a,b\n\n1,2", ",")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  test("a quote inside an unquoted field is text", () => {
    expect(parseDelimited('5" screen,x', ",")).toEqual([['5" screen', "x"]]);
  });

  test("detects comma, semicolon and tab", () => {
    expect(detectDelimiter("a,b,c\n1,2,3")).toBe(",");
    expect(detectDelimiter("Name;Price\nTea;3,50\nCake;4,20")).toBe(";");
    expect(detectDelimiter("Name\tNote\nTea\tgreen, hot")).toBe("\t");
    expect(detectDelimiter("just one column")).toBe(",");
  });
});

describe("column types", () => {
  test("numbers, with a currency or percent when every value has it", () => {
    expect(inferColumn(["1", "2.5", "", "-3"])).toEqual({ type: "number", config: {} });
    expect(inferColumn(["$1,200.00", "$35"])).toEqual({
      type: "number",
      config: { numberFormat: "currency", currency: "USD" },
    });
    expect(inferColumn(["€3,50", "€12"]).config).toEqual({
      numberFormat: "currency",
      currency: "EUR",
    });
    expect(inferColumn(["12%", "7.5%"]).config).toEqual({ numberFormat: "percent", decimals: 1 });
    expect(inferColumn(["1,234,567", "12"]).config).toEqual({ numberFormat: "commas" });
  });

  test("values a number would change stay text", () => {
    expect(inferColumn(["00123", "00456"]).type).toBe("text");
    expect(inferColumn(["+46 70 123 45 67", "+1 555 0100"]).type).toBe("text");
    expect(inferColumn(["$3", "€4"]).type).toBe("text");
    expect(inferColumn(["12%", "4"]).type).toBe("text");
  });

  test("checkboxes, dates, URLs, emails", () => {
    expect(inferColumn(["yes", "no", "Yes"]).type).toBe("checkbox");
    expect(inferColumn(["x", "", "x"]).type).toBe("checkbox");
    expect(inferColumn(["2026-11-13", "Nov 14, 2026"])).toEqual({ type: "date", config: {} });
    expect(inferColumn(["2026-11-13 14:00", "2026-11-14"]).config).toEqual({ includeTime: true });
    expect(inferColumn(["2026-11-13 → 2026-11-15"]).config).toEqual({ range: true });
    expect(inferColumn(["https://lydie.co", "www.example.com/a"]).type).toBe("url");
    expect(inferColumn(["a@b.co", "lars@lydie.co"]).type).toBe("email");
  });

  test("a few short values that repeat are a select with options in order", () => {
    const { type, config } = inferColumn(["Todo", "Done", "Todo", "Done", "Doing", "Todo"]);
    expect(type).toBe("select");
    expect(config.options?.map((o) => o.name)).toEqual(["Todo", "Done", "Doing"]);
    expect(config.options?.every((o) => o.color !== "default")).toBe(true);
  });

  test("values that disagree, or do not repeat, are text", () => {
    expect(inferColumn(["1", "two"]).type).toBe("text");
    expect(inferColumn(["2026-11-13", "soon"]).type).toBe("text");
    expect(inferColumn(["Ada", "Grace", "Linus"]).type).toBe("text");
    expect(inferColumn(["", " "]).type).toBe("text");
  });
});
