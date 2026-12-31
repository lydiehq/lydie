// Letters by what they fold to, uppercase too: SQLite's lower() knows ASCII only. Written out, so that
// every device and both view engines fold alike whatever their ICU; at most two letters each, which
// @lydie/store's SQL counts on.
const LETTERS: Readonly<Record<string, string>> = {
  a: "ÀÁÂÃÄÅàáâãäåĀāĂăĄą",
  ae: "Ææ",
  c: "ÇçĆćĈĉĊċČč",
  d: "ÐðĎďĐđ",
  e: "ÈÉÊËèéêëĒēĔĕĖėĘęĚě",
  g: "ĜĝĞğĠġĢģ",
  h: "ĤĥĦħ",
  i: "ÌÍÎÏìíîïĨĩĪīĬĭĮįİı",
  ij: "Ĳĳ",
  j: "Ĵĵ",
  k: "Ķķĸ",
  l: "ĹĺĻļĽľĿŀŁł",
  n: "ÑñŃńŅņŇňŉŊŋ",
  o: "ÒÓÔÕÖØòóôõöøŌōŎŏŐő",
  oe: "Œœ",
  r: "ŔŕŖŗŘř",
  s: "ŚśŜŝŞşŠšſȘș",
  ss: "ßẞ",
  t: "ŢţŤťŦŧȚț",
  th: "Þþ",
  u: "ÙÚÛÜùúûüŨũŪūŬŭŮůŰűŲų",
  w: "Ŵŵ",
  y: "ÝýÿŶŷŸ",
  z: "ŹźŻżŽž",
};

export const FOLDED_LETTERS: ReadonlyMap<string, string> = new Map(
  Object.entries(LETTERS).flatMap(([to, letters]) => [...letters].map((from) => [from, to])),
);

// Text as collection views order and match it: Latin letters lower-case and without their marks,
// every other character as it is.
export function foldText(text: string): string {
  if (!/[\u0080-\uffff]/.test(text)) return text.toLowerCase();
  return text.replace(/[A-Z\u0080-\uffff]/g, (c) =>
    c <= "Z" ? c.toLowerCase() : (FOLDED_LETTERS.get(c) ?? c),
  );
}
