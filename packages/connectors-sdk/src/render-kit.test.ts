import { describe, expect, test } from "bun:test";

import { helpers } from "./contract-suite";
import { fromSiteMarkdown, toHtml, toSiteMarkdown } from "./render-kit";

const ROW =
  '::::columns\n:::column{width="40%"}\n## Left\n\nText\n:::\n:::column\n:::\n:::column\n- one\n- two\n:::\n::::';

describe("site Markdown", () => {
  test("stacks a column row's blocks, and a pull of the unchanged row restores it", () => {
    const markdown = `Before\n\n${ROW}\n\nAfter\n`;
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "keep" });
    expect(text).toBe("Before\n\n## Left\n\nText\n\n- one\n- two\n\nAfter\n");
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
    // Edited on the site: the blocks come back stacked, with the edit.
    expect(fromSiteMarkdown(text.replace("Text", "Text, fixed"), rewrites)).toBe(
      "Before\n\n## Left\n\nText, fixed\n\n- one\n- two\n\nAfter\n",
    );
  });

  test("a table goes without its column widths, and a pull restores its links and widths", () => {
    const table = "| Who | Page |\n| --- | --- |\n| Ada | [[Other Note]] |";
    const other = "| A |\n| --- |\n| 1 |";
    const markdown = `> [!tip] Hi\n> :::table{widths="120 auto"}\n> ${table.replace(/\n/g, "\n> ")}\n> :::\n\n:::table{widths="90"}\n${other}\n:::`;
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    const site = table.replace("[[Other Note]]", "[Other Note](/blog/other-note/)");
    expect(text).toBe(`:::tip[Hi]\n${site}\n:::\n\n${other}`);
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("a pull restores links inside a stacked row, and the row", () => {
    const markdown =
      "See [[Other Note]].\n\n::::columns\n:::column\nA [[Other Note]] and [[Missing]]\n\n> [!tip] Hi\n> there, [[Other Note]]\n:::\n:::column\nB\n:::\n::::\n";
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    expect(text).toBe(
      "See [Other Note](/blog/other-note/).\n\nA [Other Note](/blog/other-note/) and Missing\n\n:::tip[Hi]\nthere, [Other Note](/blog/other-note/)\n:::\n\nB\n",
    );
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("a pull restores links inside an admonition, every other copy of them, and the callout", () => {
    const markdown = "See [[Other Note]].\n\n> [!tip] Hi\n> go to [[Other Note]]\n";
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    expect(text).toBe(
      "See [Other Note](/blog/other-note/).\n\n:::tip[Hi]\ngo to [Other Note](/blog/other-note/)\n:::\n",
    );
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
    // Edited on the site: the links come back; the admonition stays as edited, like an edited row.
    expect(fromSiteMarkdown(text.replace("go to", "read"), rewrites)).toBe(
      "See [[Other Note]].\n\n:::tip[Hi]\nread [[Other Note]]\n:::\n",
    );
  });

  test("a callout with a block id or a comment comes back without them", () => {
    const markdown = "> [!note]\n> A [[Other Note]] ^b1\n> %%draft%%Done\n";
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    expect(text).toBe(":::note\nA [Other Note](/blog/other-note/)\nDone\n:::\n");
    expect(fromSiteMarkdown(text, rewrites)).toBe("> [!note]\n> A [[Other Note]]\n> Done\n");
  });

  test("code blocks pass through untouched, also inside callouts, lists and column rows", () => {
    const code = [
      "```md\n> [!tip] Hi\n> body [[Other Note]] %%c%% ^b1\n```\n",
      "> [!note] N\n> ```\n> x %%c%% ^b2\n> [[Other Note]]\n> ```\n",
      "- item\n\n  ```\n  a %%c%% ^b3\n  ```\n",
      "- item\n\n      indented %%c%% ^b4\n",
      "::::columns\n:::column\n```md\n> [!tip] Hi\n> b %%c%% ^b5\n```\n:::\n:::column\nB\n:::\n::::\n",
    ];
    const markdown = `${code.join("\n")}\nSee [[Other Note]].\n`;
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    expect(text).toBe(
      "```md\n> [!tip] Hi\n> body [[Other Note]] %%c%% ^b1\n```\n\n" +
        ":::note[N]\n```\nx %%c%% ^b2\n[[Other Note]]\n```\n:::\n\n" +
        "- item\n\n  ```\n  a %%c%% ^b3\n  ```\n\n" +
        "- item\n\n      indented %%c%% ^b4\n\n" +
        "```md\n> [!tip] Hi\n> b %%c%% ^b5\n```\n\nB\n\n" +
        "See [Other Note](/blog/other-note/).\n",
    );
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("a pull leaves a rendered link or admonition inside a code block alone", () => {
    const markdown = "See [[Other Note]].\n\n> [!tip] Hi\n> there\n";
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "admonitions" });
    // Edited on the site: the link and the admonition were replaced by code samples showing them.
    const edited = text
      .replace(
        "See [Other Note](/blog/other-note/).",
        "```md\n[Other Note](/blog/other-note/)\n```",
      )
      .replace(":::tip[Hi]\nthere\n:::\n", "~~~\n:::tip[Hi]\nthere\n:::\n~~~\n");
    expect(fromSiteMarkdown(edited, rewrites)).toBe(edited);
  });

  test("an image's width and alignment stay out of its alt text, and a pull brings them back", () => {
    const markdown =
      "![[pic.png|right|300]]\n\n![A cat|center|240](cat.png)\n\n![[named.png|A dog]]\n";
    const { text, rewrites } = toSiteMarkdown(markdown, {
      ...helpers,
      assetUrl: (src) => `/files/${src}`,
      callouts: "keep",
    });
    expect(text).toBe(
      "![pic](/files/pic.png)\n\n![A cat](/files/cat.png)\n\n![A dog](/files/named.png)\n",
    );
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("a person and a reminder go out as words, without ids, and a pull brings them back", () => {
    const markdown =
      "Ask [@Maya](lydie:user/u_81) by [Friday](lydie:remind/2027-01-08?for=u_81), or [mail](mailto:a@example.com).\n";
    const { text, rewrites } = toSiteMarkdown(markdown, { ...helpers, callouts: "keep" });
    expect(text).toBe("Ask @Maya by Friday, or [mail](mailto:a@example.com).\n");
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("leaves other directives alone", () => {
    const markdown = "::::columns{gap=2}\n:::column\nA\n:::\n::::\n\n:::note\nB\n:::\n";
    expect(toSiteMarkdown(markdown, { ...helpers, callouts: "keep" }).text).toBe(markdown);
  });
});

describe("a collection shown in a page", () => {
  const ID = "01973200-0000-7000-8000-00000000000a";
  const titled = { ...helpers, titleOf: (id: string) => (id === ID ? "Films" : null) };
  const markdown = `![[Books.base#Board]]\n\n![[${ID}.base]]\n`;

  test("is its title in Markdown, and a pull brings the embed back", () => {
    const { text, rewrites } = toSiteMarkdown(markdown, { ...titled, callouts: "keep" });
    expect(text).toBe("Books > Board\n\nFilms\n");
    expect(fromSiteMarkdown(text, rewrites)).toBe(markdown);
  });

  test("is its title in HTML", () => {
    expect(toHtml(markdown, titled)).toBe(
      '<div class="embed">Books</div>\n<div class="embed">Films</div>',
    );
  });

  test("is left out when only its id is known", () => {
    const { text } = toSiteMarkdown(`A\n\n![[${ID}.base]]\n`, { ...helpers, callouts: "keep" });
    expect(text.trim()).toBe("A");
  });
});
