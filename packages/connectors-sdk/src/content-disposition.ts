// `Content-Disposition` for every file Lydie sends (RFC 6266): downloads, and uploads to
// connectors. Browsers drop a `filename*`
// whose value breaks RFC 8187, and `encodeURIComponent` leaves `'`, `(`, `)` and `*` alone, so a
// workspace called "Maya's studio" downloaded as `export.zip` (LYD-390).

const FALLBACK = "download";
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// RFC 8187 value-chars: attr-char as is, every other UTF-8 byte as %XX.
function encodeExtValue(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

// The plain `filename="…"` for clients without `filename*`, and for WordPress, which reads only
// that one, takes the quotes off without unescaping, and splits the header at every ";".
function asciiFallback(name: string): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7e]+/g, "_")
    .replace(/["\\/;]/g, "_")
    .trim();
  return /[A-Za-z0-9]/.test(ascii) ? ascii : FALLBACK;
}

export function contentDisposition(type: "attachment" | "inline", filename: string): string {
  const name = filename.replace(CONTROL, "").replace(LONE_SURROGATE, "�").trim() || FALLBACK;
  return `${type}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeExtValue(name)}`;
}
