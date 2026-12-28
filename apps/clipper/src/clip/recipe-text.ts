// Text cleanup for recipe data: entities, stray tags, durations, quantities. Pure, no DOM.

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
  zwj: "",
  zwnj: "",
  ndash: "–",
  mdash: "—",
  minus: "−",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  lsaquo: "‹",
  rsaquo: "›",
  prime: "′",
  Prime: "″",
  bull: "•",
  middot: "·",
  deg: "°",
  times: "×",
  divide: "÷",
  plusmn: "±",
  frac12: "½",
  frac13: "⅓",
  frac23: "⅔",
  frac14: "¼",
  frac34: "¾",
  frac15: "⅕",
  frac16: "⅙",
  frac18: "⅛",
  frac38: "⅜",
  frac58: "⅝",
  frac78: "⅞",
  frasl: "⁄",
  sup1: "¹",
  sup2: "²",
  sup3: "³",
  micro: "µ",
  cent: "¢",
  pound: "£",
  euro: "€",
  yen: "¥",
  copy: "©",
  reg: "®",
  trade: "™",
  sect: "§",
  para: "¶",
  iexcl: "¡",
  iquest: "¿",
  szlig: "ß",
  oelig: "œ",
  OElig: "Œ",
};

// The accented letters, both cases: "eacute" → é, "Eacute" → É.
const ACCENTS: Record<string, string> = {
  acute: "́",
  grave: "̀",
  circ: "̂",
  uml: "̈",
  tilde: "̃",
  ring: "̊",
  cedil: "̧",
};
const SPECIAL_LETTERS: Record<string, string> = {
  aelig: "æ",
  AElig: "Æ",
  oslash: "ø",
  Oslash: "Ø",
  eth: "ð",
  ETH: "Ð",
  thorn: "þ",
  THORN: "Þ",
};

function named(name: string): string | undefined {
  const plain = NAMED[name] ?? SPECIAL_LETTERS[name];
  if (plain !== undefined) return plain;
  const match = /^([a-zA-Z])(acute|grave|circ|uml|tilde|ring|cedil)$/.exec(name);
  if (!match) return undefined;
  const [, letter, accent] = match;
  return `${letter}${ACCENTS[accent!]}`.normalize("NFC");
}

export function decodeEntities(value: string): string {
  return value.replace(/&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return named(body) ?? whole;
  });
}

// Tags that sit inside a word or phrase ("<a>homemade</a>", "<b>1</b> cup") vanish; any other tag
// separates text.
const INLINE_TAG =
  /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|font|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)\b[^>]*>/gi;

// JSON-LD text is often HTML-escaped, carries tags, or both (`&lt;b&gt;`, decoded twice by some
// sites). Sites that strip their own links leave "homemade )": spaces before a closing bracket,
// comma or full stop go. Not before ":;!?", which French typography spaces on purpose.
export function clean(value: string): string {
  let text = value;
  for (let i = 0; i < 2 && /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|</i.test(text); i++) {
    text = decodeEntities(text.replace(INLINE_TAG, "").replace(/<[^>]+>/g, " "));
  }
  return text
    .replace(/\s+/g, " ")
    .replace(/([([])\s+/g, "$1")
    .replace(/\s+([,.)\]])(?=[\s,.;:!?)\]]|$)/g, "$1")
    .trim();
}

const COOKING_FRACTIONS: [number, string][] = [
  [1 / 8, "⅛"],
  [1 / 4, "¼"],
  [1 / 3, "⅓"],
  [3 / 8, "⅜"],
  [1 / 2, "½"],
  [5 / 8, "⅝"],
  [2 / 3, "⅔"],
  [3 / 4, "¾"],
  [7 / 8, "⅞"],
];

// 0.333 → "⅓", 1.5 → "1½"; null for a value no cook would write as a fraction (0.3, 2.45).
export function fraction(value: number): string | null {
  const whole = Math.floor(value + 0.01);
  const part = value - whole;
  if (Math.abs(part) < 0.01) return String(whole);
  const match = COOKING_FRACTIONS.find(([v]) => Math.abs(v - part) < 0.01);
  if (!match) return null;
  return `${whole || ""}${match[1]}`;
}

// Metric amounts stay decimal ("1.5 kg"); cups, spoons, pounds and counts become fractions.
const METRIC =
  /^(?:mg|g|gr|grams?|grammes?|kg|kilos?|kilograms?|ml|cl|dl|l|lt|liters?|litres?|millilit(?:er|re)s?|cm|mm|%)\b/i;

// The leading quantity of an ingredient as a cook writes it: "0.5 teaspoon salt" → "½ teaspoon
// salt". Only the quantity at the start, and only when it is a decimal.
export function friendlyQuantity(ingredient: string): string {
  const match = /^(\d*[.,]\d+)(?:(\s*(?:-|–|to)\s*)(\d*[.,]\d+|\d+))?(?=\s)/.exec(ingredient);
  if (!match) return ingredient;
  const rest = ingredient.slice(match[0].length);
  if (METRIC.test(rest.trimStart())) return ingredient;
  // "1,5" is a decimal; "1,500" is a thousand and five hundred.
  if (/,\d{3}$/.test(match[1]!)) return ingredient;
  const convert = (n: string) => fraction(Number(n.replace(",", ".")));
  const first = convert(match[1]!);
  const second = match[3] === undefined ? "" : convert(match[3]);
  if (first === null || second === null) return ingredient;
  return `${first}${match[3] === undefined ? "" : `${match[2]}${second}`}${rest}`;
}

export function cleanIngredient(value: string): string {
  return (
    friendlyQuantity(clean(value))
      // WP Recipe Maker wraps notes that already have parentheses in another pair.
      .replace(/\(\((.*)\)\)/g, "($1)")
      .replace(/\(\s*\)/g, "")
      .replace(/\(\s*,\s*/g, "(")
      .replace(/\s+([,.)\]])(?=[\s,.;:!?)\]]|$)/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim()
  );
}

const UNIT_MINUTES: [RegExp, number][] = [
  [/^(?:d|days?|tage?n?)$/i, 24 * 60],
  [/^(?:h|hrs?|hours?|std|stunden?|heures?)$/i, 60],
  [/^(?:m|mins?|minutes?|minuten?)$/i, 1],
  [/^(?:s|secs?|seconds?|sekunden?)$/i, 1 / 60],
];

// Minutes in an ISO 8601 duration ("PT1H15M", "P0DT45M", "PT745M") or in plain words ("1 hour
// 30 minutes"). null when there is no duration in it, 0 for "PT0S".
export function durationMinutes(value: string): number | null {
  const text = value.trim();
  const iso =
    /^P(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/i.exec(
      text,
    );
  if (iso) {
    const [, w, d, h, m, s] = iso.map((part) =>
      part ? Number(part.replace(",", ".")) : undefined,
    );
    if ([w, d, h, m, s].every((part) => part === undefined)) return null;
    return (w ?? 0) * 7 * 24 * 60 + (d ?? 0) * 24 * 60 + (h ?? 0) * 60 + (m ?? 0) + (s ?? 0) / 60;
  }
  let total = 0;
  let found = false;
  for (const [, amount, unit] of text.matchAll(/(\d+(?:[.,]\d+)?)\s*([a-zäöü]+)/gi)) {
    const factor = UNIT_MINUTES.find(([pattern]) => pattern.test(unit!))?.[1];
    if (factor === undefined) continue;
    total += Number(amount!.replace(",", ".")) * factor;
    found = true;
  }
  return found ? total : null;
}

// 45 → "45 min", 745 → "12 h 25 min", 2880 → "2 d". Seconds round up to a minute.
export function formatMinutes(minutes: number): string {
  const total = Math.ceil(minutes - 1e-9);
  if (total <= 0) return "";
  const days = total >= 48 * 60 ? Math.floor(total / (24 * 60)) : 0;
  const hours = Math.floor((total - days * 24 * 60) / 60);
  const rest = total % 60;
  return [days ? `${days} d` : "", hours ? `${hours} h` : "", rest ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ");
}

export function formatDuration(value: string): string {
  const minutes = durationMinutes(value);
  return minutes === null ? "" : formatMinutes(minutes);
}

// Words with diacritics and fractions folded away, for comparing two spellings of an ingredient.
export function words(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z]+/)
      .filter((word) => word.length > 2),
  );
}
