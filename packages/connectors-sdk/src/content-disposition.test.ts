import { describe, expect, test } from "bun:test";

import { contentDisposition } from "./content-disposition";

// The parameters as a browser reads them: the quoted fallback and the decoded RFC 8187 value.
function parse(header: string) {
  const match = /^(\w+); filename="((?:[^"\\]|\\.)*)"; filename\*=UTF-8''([^\s;]*)$/.exec(header);
  if (!match) throw new Error(`Malformed: ${header}`);
  const [, type, fallback, ext] = match;
  return { type, fallback, ext: ext!, name: decodeURIComponent(ext!) };
}

// RFC 8187 attr-char, plus %XX.
const VALUE_CHARS = /^(?:[A-Za-z0-9!#$&+\-.^_`|~]|%[0-9A-F]{2})*$/;

describe("contentDisposition", () => {
  test("encodes an apostrophe in filename*", () => {
    const header = contentDisposition("attachment", "Maya's studio 2026-11-15.zip");
    expect(header).toBe(
      `attachment; filename="Maya's studio 2026-11-15.zip"; filename*=UTF-8''Maya%27s%20studio%202026-11-15.zip`,
    );
  });

  test("encodes spaces and the other characters encodeURIComponent leaves", () => {
    const { ext, name, fallback } = parse(contentDisposition("attachment", "a (b) * c!~.txt"));
    expect(ext).toBe("a%20%28b%29%20%2A%20c!~.txt");
    expect(ext).toMatch(VALUE_CHARS);
    expect(name).toBe("a (b) * c!~.txt");
    expect(fallback).toBe("a (b) * c!~.txt");
  });

  test("keeps emoji and non-Latin scripts in filename*, ASCII in the fallback", () => {
    for (const filename of ["🚀 Launch.md", "日本語のノート.zip", "Заметки.zip", "مذكرات.zip"]) {
      const { ext, name, fallback } = parse(contentDisposition("attachment", filename));
      expect(ext).toMatch(VALUE_CHARS);
      expect(name).toBe(filename);
      expect(fallback).toMatch(/^[\x20-\x7e]+$/);
    }
    expect(parse(contentDisposition("attachment", "🚀 Launch.md")).fallback).toBe("_ Launch.md");
    expect(parse(contentDisposition("attachment", "日本語のノート.zip")).fallback).toBe("_.zip");
  });

  test("drops accents from the fallback", () => {
    const { fallback, name } = parse(contentDisposition("inline", "Café Müller.png"));
    expect(fallback).toBe("Cafe Muller.png");
    expect(name).toBe("Café Müller.png");
  });

  test("replaces quotes, backslashes, slashes and semicolons in the fallback", () => {
    const filename = `say "hi"; a\\b/c.txt`;
    const { fallback, ext, name } = parse(contentDisposition("attachment", filename));
    expect(fallback).toBe("say _hi__ a_b_c.txt");
    expect(ext).toMatch(VALUE_CHARS);
    expect(ext).toContain("%22");
    expect(ext).toContain("%2F");
    expect(ext).toContain("%5C");
    expect(name).toBe(filename);
  });

  test("strips control characters, so the header cannot be split", () => {
    const header = contentDisposition("attachment", "a\r\nSet-Cookie: x\u0000.txt");
    // oxlint-disable-next-line no-control-regex
    expect(header).not.toMatch(/[\r\n\u0000]/);
    expect(parse(header).name).toBe("aSet-Cookie: x.txt");
  });

  test("falls back to a name when nothing usable is left", () => {
    expect(contentDisposition("attachment", "")).toBe(
      `attachment; filename="download"; filename*=UTF-8''download`,
    );
    expect(parse(contentDisposition("attachment", " \r\n\t ")).name).toBe("download");
    const symbols = parse(contentDisposition("attachment", `"/\\"`));
    expect(symbols.fallback).toBe("download");
    expect(symbols.name).toBe(`"/\\"`);
    const script = parse(contentDisposition("attachment", "日本語"));
    expect(script.fallback).toBe("download");
    expect(script.name).toBe("日本語");
  });

  test("replaces lone surrogates instead of throwing", () => {
    expect(parse(contentDisposition("attachment", "a\uD800b.txt")).name).toBe("a�b.txt");
  });
});
