// A table of text (a CSV or TSV file, a block pasted into an empty collection) as a collection:
// the first line names the properties, the first column gives the pages' titles, each other
// column becomes a property whose type is read from its values. Pure.
//
// Type inference is conservative: a column is a number, date, checkbox, URL, email or select only
// when every non-empty value reads as one; anything else is text, so nothing pasted is lost.
import { COLORS } from "@lydie/plugin-api/databases";
import type { PropertyConfigInput, PropertyType, PropertyValue } from "@lydie/plugin-api/databases";
import { parseBooleanText, parseDateRangeText, parseNumberText } from "@lydie/plugin-api/grid";

export type Delimiter = "," | ";" | "\t";

export type ImportedProperty = { name: string; type: PropertyType; config: PropertyConfigInput };

export type ImportedTable = {
  titleName: string;
  properties: ImportedProperty[];
  // `values` follow `properties` (null: empty).
  rows: { title: string; values: PropertyValue[] }[];
};

const NAME_MAX = 200;
const TITLE_MAX = 255;

// ---- Delimited text (RFC 4180)

// Fields split by `delimiter`; a field that starts with a quote runs to the closing quote ("" is a
// quote inside), line breaks included. CRLF, CR and LF end records; a leading BOM is dropped;
// lines with nothing on them are skipped.
export function parseDelimited(text: string, delimiter: Delimiter): string[][] {
  const source = text.startsWith("﻿") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let atStart = true;
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
    cell = "";
    atStart = true;
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (ch === '"' && atStart) {
      quoted = true;
      atStart = false;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
      atStart = true;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      endRow();
    } else {
      cell += ch;
      atStart = false;
    }
  }
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

// The delimiter that splits the first lines into the same number of fields (more than one), the
// most fields winning; a comma when none does.
export function detectDelimiter(text: string): Delimiter {
  const sample = text.slice(0, 64 * 1024);
  let best: { delimiter: Delimiter; score: number } = { delimiter: ",", score: 0 };
  for (const delimiter of ["\t", ",", ";"] as const) {
    const rows = parseDelimited(sample, delimiter).slice(0, 20);
    // The last sampled line may be cut short.
    const whole = rows.length > 1 && sample.length < text.length ? rows.slice(0, -1) : rows;
    const width = whole[0]?.length ?? 0;
    if (width < 2) continue;
    const consistent = whole.filter((r) => r.length === width).length / whole.length;
    const score = consistent * 1000 + width;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

export function parseTableText(text: string): string[][] {
  return parseDelimited(text, detectDelimiter(text));
}

// ---- Types

const CURRENCIES: Record<string, string> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
  "₩": "KRW",
  "₽": "RUB",
  "₺": "TRY",
  "₪": "ILS",
  "฿": "THB",
  "₫": "VND",
  "₴": "UAH",
  "₦": "NGN",
  "₱": "PHP",
};
const CURRENCY_SOURCE =
  /[$€£¥₹₩₽₺₪฿₫₴₦₱]|\b(?:USD|EUR|GBP|JPY|CHF|SEK|NOK|DKK|CAD|AUD|NZD|INR|CNY|BRL)\b/.source;
const CURRENCY_TEXT = new RegExp(CURRENCY_SOURCE, "gi");
const HAS_CURRENCY = new RegExp(CURRENCY_SOURCE, "i");

const URL_TEXT = /^(?:https?:\/\/|www\.)[^\s]+\.[^\s]+$/i;
const EMAIL_TEXT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The first number of "13/04/2026" or "13-04-2026": over 12, the day comes first.
const DAY_FIRST = /^(\d{1,2})[/-]\d{1,2}[/-]\d{2,4}\b/;

// The currency every value names, or null (none, several, or one without a code).
function currencyOf(values: readonly string[]): string | null {
  let code: string | null = null;
  for (const value of values) {
    const found = [...value.matchAll(CURRENCY_TEXT)].map(
      (m) => CURRENCIES[m[0]] ?? m[0].toUpperCase(),
    );
    if (found.length !== 1) return null;
    if (code !== null && found[0] !== code) return null;
    code = found[0]!;
  }
  return code;
}

// A number column: every value a number, none that a number would change ("007" keeps its zeros,
// "+46 70 123" is a phone number), and the format they are written in.
function numberColumn(values: readonly string[]): PropertyConfigInput | null {
  for (const value of values) {
    if (parseNumberText(value) === null) return null;
    if (/^0\d/.test(value) || value.startsWith("+")) return null;
  }
  const currency = currencyOf(values);
  if (currency) return { numberFormat: "currency", currency };
  if (values.some((v) => HAS_CURRENCY.test(v))) return null;
  if (values.every((v) => v.endsWith("%"))) {
    const decimals = Math.max(...values.map((v) => /[.,](\d+)%$/.exec(v)?.[1]?.length ?? 0));
    return decimals > 0 ? { numberFormat: "percent", decimals } : { numberFormat: "percent" };
  }
  if (values.some((v) => v.endsWith("%"))) return null;
  if (values.some((v) => /\d[,.\s ]\d{3}(?:\D|$)/.test(v) && parseNumberText(v)! >= 1000))
    return { numberFormat: "commas" };
  return {};
}

// "13/04/2026" anywhere in a column: its other slashed dates are day first too.
const dayFirstIn = (values: readonly string[]) =>
  values.some((v) => Number(DAY_FIRST.exec(v.trim())?.[1] ?? 0) > 12);

function dateColumn(values: readonly string[]): PropertyConfigInput | null {
  const dayFirst = dayFirstIn(values);
  const parsed = values.map((v) => parseDateRangeText(v, { dayFirst }));
  if (parsed.some((d) => d === null)) return null;
  const config: PropertyConfigInput = {};
  if (parsed.some((d) => d!.includes("T"))) config.includeTime = true;
  if (parsed.some((d) => d!.includes("/"))) config.range = true;
  return config;
}

// Few short values, each used more than once on average.
function selectColumn(values: readonly string[]): PropertyConfigInput | null {
  const names: string[] = [];
  for (const value of values) {
    if (value.length > 60 || value.includes("\n")) return null;
    if (!names.includes(value)) names.push(value);
    if (names.length > 12) return null;
  }
  if (values.length < names.length * 2) return null;
  const colors = COLORS.filter((c) => c !== "default");
  return { options: names.map((name, i) => ({ name, color: colors[i % colors.length]! })) };
}

export function inferColumn(cells: readonly string[]): {
  type: PropertyType;
  config: PropertyConfigInput;
} {
  const values = cells.map((c) => c.trim()).filter(Boolean);
  if (values.length === 0) return { type: "text", config: {} };
  const number = numberColumn(values);
  if (number) return { type: "number", config: number };
  if (values.every((v) => parseBooleanText(v) !== null)) return { type: "checkbox", config: {} };
  const date = dateColumn(values);
  if (date) return { type: "date", config: date };
  if (values.every((v) => URL_TEXT.test(v))) return { type: "url", config: {} };
  if (values.every((v) => EMAIL_TEXT.test(v))) return { type: "email", config: {} };
  const select = selectColumn(values);
  if (select) return { type: "select", config: select };
  return { type: "text", config: {} };
}

// A cell's value in a column `inferColumn` typed (null: empty). A date range in a column without
// ranges keeps its start.
export function cellValue(
  property: ImportedProperty,
  text: string,
  options: { dayFirst?: boolean } = {},
): PropertyValue {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  switch (property.type) {
    case "number":
      return parseNumberText(trimmed);
    case "checkbox":
      return parseBooleanText(trimmed);
    case "date": {
      const date = parseDateRangeText(trimmed, options);
      return date && !property.config.range ? date.split("/")[0]! : date;
    }
    case "text":
      return text;
    default:
      return trimmed;
  }
}

// ---- Tables

const clean = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max).trim();

// Header names: "Column N" for an empty one, a number after one already used (any case).
export function columnNames(header: readonly string[], width: number): string[] {
  const taken = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    const base = clean(header[i] ?? "", NAME_MAX - 4) || (i === 0 ? "Name" : `Column ${i + 1}`);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    taken.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

// Rows of cells, the first being the header, as a collection. Lines with no text are left out.
export function tableFromRows(matrix: readonly (readonly string[])[]): ImportedTable {
  const width = Math.max(1, ...matrix.map((r) => r.length));
  const names = columnNames(matrix[0] ?? [], width);
  const body = matrix.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
  const columns = names.slice(1).map((name, i) => {
    const cells = body.map((r) => r[i + 1] ?? "");
    const property: ImportedProperty = { name, ...inferColumn(cells) };
    return { property, dayFirst: property.type === "date" && dayFirstIn(cells) };
  });
  return {
    titleName: names[0]!,
    properties: columns.map((c) => c.property),
    rows: body.map((r) => ({
      title: clean(r[0] ?? "", TITLE_MAX),
      values: columns.map((c, i) =>
        cellValue(c.property, r[i + 1] ?? "", { dayFirst: c.dayFirst }),
      ),
    })),
  };
}

export function tableFromText(text: string): ImportedTable {
  return tableFromRows(parseTableText(text));
}

// A file's name as a collection's title: without its extension.
export function titleFromFileName(name: string): string {
  return clean(name.replace(/\.(csv|tsv|txt)$/i, ""), TITLE_MAX) || "Imported collection";
}
