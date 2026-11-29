// Character references (`&#233;`, `&#x1F600;`) and named entities in HTML or XML text, without a
// DOM. A numeric reference that is not a character (0, a surrogate, past U+10FFFF) becomes U+FFFD,
// as browsers do; an unknown name is left as written. The pattern is bounded, so untrusted text
// of any length is scanned in linear time.

// The XML entities; HTML adds `nbsp` (`HTML_ENTITIES`).
export const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
export const HTML_ENTITIES: Readonly<Record<string, string>> = { ...XML_ENTITIES, nbsp: " " };

const REFERENCE = /&(#[xX][0-9a-fA-F]{1,8}|#\d{1,8}|[a-zA-Z]{1,32});/g;

export function decodeEntities(
  text: string,
  names: Readonly<Record<string, string>> = HTML_ENTITIES,
): string {
  return text.replace(REFERENCE, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code =
        ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : "�";
    }
    return Object.hasOwn(names, ref.toLowerCase()) ? names[ref.toLowerCase()]! : whole;
  });
}
