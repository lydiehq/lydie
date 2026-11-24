import { describe, expect, test } from "bun:test";

import {
  blockKey,
  contentToMarkdown,
  type DocBlock,
  rebaseBlocks,
  splitBlocks,
} from "./wordpress-blocks";

const paragraph = (text: string) => `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->`;

// What the block editor saves: list items as inner blocks, a captioned image, a quote with a
// citation, an embed, buttons and a dynamic block.
const POST = [
  paragraph(
    'Our spring collection is here. It took <strong>eight months</strong> and <a href="https://example.com/samples">forty samples</a>.',
  ),
  '<!-- wp:heading -->\n<h2 class="wp-block-heading">What\'s new</h2>\n<!-- /wp:heading -->',
  '<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>Linen shirts</li>\n<!-- /wp:list-item -->\n\n<!-- wp:list-item -->\n<li>A canvas tote</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->',
  '<!-- wp:image {"id":5,"sizeSlug":"full"} -->\n<figure class="wp-block-image size-full"><img src="https://shop.example/tote.png" alt="The tote" class="wp-image-5"/><figcaption class="wp-element-caption">In canvas</figcaption></figure>\n<!-- /wp:image -->',
  '<!-- wp:embed {"url":"https://www.youtube.com/watch?v=x","type":"video"} -->\n<figure class="wp-block-embed"><div class="wp-block-embed__wrapper">\nhttps://www.youtube.com/watch?v=x\n</div></figure>\n<!-- /wp:embed -->',
  '<!-- wp:quote -->\n<blockquote class="wp-block-quote"><!-- wp:paragraph -->\n<p>The best tote.</p>\n<!-- /wp:paragraph --><cite>A customer</cite></blockquote>\n<!-- /wp:quote -->',
  '<!-- wp:latest-posts {"postsToShow":3} /-->',
  paragraph("Thanks for reading."),
].join("\n\n");

describe("splitBlocks", () => {
  test("top-level blocks, with their inner blocks, self-closing ones and HTML between them", () => {
    const blocks = splitBlocks(`${POST}\n\n<p>Stray HTML</p>`);
    expect(blocks.map((b) => b.name)).toEqual([
      "core/paragraph",
      "core/heading",
      "core/list",
      "core/image",
      "core/embed",
      "core/quote",
      "core/latest-posts",
      "core/paragraph",
      null,
    ]);
    expect(blocks[2]!.raw).toContain("<!-- /wp:list-item --></ul>\n<!-- /wp:list -->");
    expect(blocks[6]!.raw).toBe('<!-- wp:latest-posts {"postsToShow":3} /-->');
  });

  test("classic content: one block per paragraph, kept as written", () => {
    const blocks = splitBlocks("First line\nsecond line.\n\n<ul>\n<li>One</li>\n</ul>\n\nLast.");
    expect(blocks.map((b) => b.raw)).toEqual([
      "First line\nsecond line.",
      "<ul>\n<li>One</li>\n</ul>",
      "Last.",
    ]);
    expect(blocks[0]!.html).toBe("<p>First line<br>\nsecond line.</p>");
  });
});

describe("contentToMarkdown", () => {
  test("reads what Markdown can hold, and keeps the rest as ```wordpress fences", () => {
    expect(contentToMarkdown(POST)).toBe(
      [
        "Our spring collection is here. It took **eight months** and [forty samples](https://example.com/samples).",
        "## What's new",
        "- Linen shirts\n- A canvas tote",
        // The caption is the image's title, which renders back as one.
        '![The tote](https://shop.example/tote.png "In canvas")',
        '```wordpress\n<!-- wp:embed {"url":"https://www.youtube.com/watch?v=x","type":"video"} -->\n<figure class="wp-block-embed"><div class="wp-block-embed__wrapper">\nhttps://www.youtube.com/watch?v=x\n</div></figure>\n<!-- /wp:embed -->\n```',
        "> The best tote.\n>\n> A customer",
        '```wordpress\n<!-- wp:latest-posts {"postsToShow":3} /-->\n```',
        "Thanks for reading.",
      ].join("\n\n") + "\n",
    );
  });

  test("classic posts: paragraphs and line breaks as WordPress shows them, an iframe kept", () => {
    expect(
      contentToMarkdown(
        'Moved to <strong>12 Mill Lane</strong>.\nSame hours.\n\n<iframe src="https://maps.example/x"></iframe>\n\nSee you!',
      ),
    ).toBe(
      'Moved to **12 Mill Lane**.\\\nSame hours.\n\n```wordpress\n<iframe src="https://maps.example/x"></iframe>\n```\n\nSee you!\n',
    );
  });

  test("Lydie's own markup reads back: callouts, math, task lists, columns", () => {
    const html = [
      '<!-- wp:html -->\n<div class="callout" data-type="callout" data-kind="tip"><div class="callout-title" data-callout-title>Remember</div><div class="callout-body" data-callout-content><p>Tests matter.</p></div></div>\n<!-- /wp:html -->',
      '<!-- wp:html -->\n<div class="callout" data-type="callout" data-kind="note"><div class="callout-title" data-callout-title>Note</div><div class="callout-body" data-callout-content><p>No title.</p></div></div>\n<!-- /wp:html -->',
      paragraph('Energy: <span class="math-inline">\\(e = mc^2\\)</span>'),
      '<!-- wp:html -->\n<ul class="task-list"><li class="task-item"><input type="checkbox" disabled checked><p>Done</p></li><li class="task-item"><input type="checkbox" disabled><p>Not yet</p></li></ul>\n<!-- /wp:html -->',
      '<!-- wp:columns -->\n<div class="wp-block-columns"><!-- wp:column {"width":"40%"} -->\n<div class="wp-block-column" style="flex-basis:40%">' +
        paragraph("Left") +
        '</div>\n<!-- /wp:column -->\n<!-- wp:column -->\n<div class="wp-block-column">' +
        paragraph("Right") +
        "</div>\n<!-- /wp:column --></div>\n<!-- /wp:columns -->",
    ].join("\n\n");
    expect(contentToMarkdown(html)).toBe(
      [
        "> [!tip] Remember\n> Tests matter.",
        "> [!note]\n> No title.",
        "Energy: $e = mc^2$",
        "- [x] Done\n- [ ] Not yet",
        '::::columns\n:::column{width="40%"}\nLeft\n:::\n\n:::column\nRight\n:::\n::::',
      ].join("\n\n") + "\n",
    );
  });

  test("a fence is longer than any backticks in the block", () => {
    const markdown = contentToMarkdown(
      "<!-- wp:shortcode -->\n[code]```js```[/code]\n<!-- /wp:shortcode -->",
    );
    expect(markdown).toBe(
      "````wordpress\n<!-- wp:shortcode -->\n[code]```js```[/code]\n<!-- /wp:shortcode -->\n````\n",
    );
  });

  test("empty paragraphs read as nothing", () => {
    expect(contentToMarkdown(`${paragraph("")}\n\n${paragraph("Text")}`)).toBe("Text\n");
  });
});

describe("rebaseBlocks", () => {
  const keyed = (raw: string): DocBlock => ({
    key: splitBlocks(raw).map(blockKey).join("\n\n"),
    html: raw,
  });
  const blocks = splitBlocks(POST).map((b) => b.raw);

  test("the same blocks in the same order: the post as it is", () => {
    expect(rebaseBlocks(POST, blocks.map(keyed))).toBe(POST);
  });

  test("a changed block is the document's; every other block keeps the post's markup", () => {
    const doc = blocks.map(keyed);
    doc[7] = keyed(paragraph("Thanks for reading, see you soon."));
    const out = rebaseBlocks(POST, doc);
    expect(out).toBe(POST.replace("Thanks for reading.", "Thanks for reading, see you soon."));
  });

  test("a block written differently but reading the same keeps the post's markup", () => {
    const doc = blocks.map(keyed);
    // The document renders the list without inner blocks and without the post's class.
    doc[2] = keyed(
      "<!-- wp:list -->\n<ul><li>Linen shirts</li><li>A canvas tote</li></ul>\n<!-- /wp:list -->",
    );
    expect(rebaseBlocks(POST, doc)).toBe(POST);
  });

  test("a moved block keeps its markup; a removed one is gone", () => {
    const doc = blocks.map(keyed).filter((_, i) => i !== 4); // without the embed
    const [latest] = doc.splice(5, 1);
    doc.unshift(latest!);
    const out = rebaseBlocks(POST, doc);
    expect(
      out.startsWith('<!-- wp:latest-posts {"postsToShow":3} /-->\n\n<!-- wp:paragraph -->'),
    ).toBe(true);
    expect(out).not.toContain("wp:embed");
    expect(out).toContain(blocks[3]!);
  });

  test("an opaque block matches its fence, and empty blocks stay with the block after them", () => {
    const base = `${paragraph("")}\n\n${blocks[6]}\n\n${paragraph("End.")}`;
    const out = rebaseBlocks(base, [
      { key: `opaque:${blocks[6]!}`, html: "(rendered fence)" },
      keyed(paragraph("The end.")),
    ]);
    expect(out).toBe(`${paragraph("")}\n\n${blocks[6]}\n\n${paragraph("The end.")}`);
  });
});
