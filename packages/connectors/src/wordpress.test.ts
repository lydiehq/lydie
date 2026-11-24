import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { connectorContract, helpers, sampleDoc } from "@lydie/connectors-sdk/contract-suite";

import { createFakeWordPress, type FakeWordPress } from "./fakes/wordpress";
import { testContext } from "./test-context";
import { wordpressConnector } from "./wordpress";

connectorContract(
  "wordpress",
  async () => {
    const fake = await createFakeWordPress();
    return {
      connector: wordpressConnector as never,
      settings: { siteUrl: fake.siteUrl },
      credentials: { username: fake.username, applicationPassword: fake.password },
      badCredentials: { username: fake.username, applicationPassword: "wrong password 1234" },
      config: { status: "publish" },
      async remoteEdit(id) {
        const post = fake.posts.get(Number(id))!;
        fake.edit(post.id, { content: `${post.content}\n<p>Added in wp-admin.</p>` });
      },
      isLive: async (id) => fake.posts.get(Number(id))?.status === "publish",
      stop: () => fake.stop(),
    };
  },
  { context: testContext },
);

describe("wordpress connector", () => {
  let fake: FakeWordPress;
  beforeAll(async () => {
    fake = await createFakeWordPress();
  });
  afterAll(() => fake.stop());

  const ctx = () =>
    testContext({
      connector: wordpressConnector as never,
      settings: { siteUrl: fake.siteUrl },
      credentials: { username: fake.username, applicationPassword: fake.password },
    }) as Parameters<typeof wordpressConnector.open>[0];

  test("renders Gutenberg blocks with a Custom HTML fallback, and safe HTML", () => {
    const config = wordpressConnector.configSchema.parse({});
    const doc = sampleDoc({
      markdown:
        "## Title\n\nText <script>alert(1)</script>\n\n```js\nlet a = 1;\n```\n\n> [!note]\n> Hi\n\n---\n",
    });
    const out = wordpressConnector.render(doc, config, helpers).payload as {
      content: string;
      fields: { status: string };
    };
    expect(out.content).toContain(
      '<!-- wp:heading -->\n<h2 class="wp-block-heading">Title</h2>\n<!-- /wp:heading -->',
    );
    expect(out.content).toContain("&lt;script&gt;");
    expect(out.content).not.toContain("<script>");
    expect(out.content).toContain('<!-- wp:code -->\n<pre class="wp-block-code"><code>let a = 1;');
    expect(out.content).toContain('<!-- wp:html -->\n<div class="callout"');
    expect(out.content).toContain("<!-- wp:separator -->");
    expect(out.fields.status).toBe("draft");
    const classic = wordpressConnector.render(
      doc,
      wordpressConnector.configSchema.parse({ format: "classic" }),
      helpers,
    );
    expect((classic.payload as { content: string }).content).not.toContain("<!-- wp:");
  });

  test("renders a table as a Table block, without the share page's wrapper", () => {
    const doc = sampleDoc({ markdown: "| A | B |\n| --- | --- |\n| 1 | 2 |\n" });
    const blocks = wordpressConnector.render(
      doc,
      wordpressConnector.configSchema.parse({}),
      helpers,
    ).payload as { content: string };
    expect(blocks.content).toBe(
      '<!-- wp:table -->\n<figure class="wp-block-table"><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></figure>\n<!-- /wp:table -->',
    );
  });

  test("renders columns as Columns blocks with their widths", () => {
    const doc = sampleDoc({
      markdown:
        '::::columns\n:::column{width="40%"}\n## Left\n\nText\n:::\n:::column\nRight\n:::\n::::\n',
    });
    const blocks = wordpressConnector.render(
      doc,
      wordpressConnector.configSchema.parse({}),
      helpers,
    ).payload as { content: string };
    expect(blocks.content).toBe(
      [
        '<!-- wp:columns -->\n<div class="wp-block-columns"><!-- wp:column {"width":"40%"} -->',
        '<div class="wp-block-column" style="flex-basis:40%"><!-- wp:heading -->',
        '<h2 class="wp-block-heading">Left</h2>',
        "<!-- /wp:heading -->",
        "<!-- wp:paragraph -->\n<p>Text</p>\n<!-- /wp:paragraph --></div>",
        "<!-- /wp:column -->",
        '<!-- wp:column -->\n<div class="wp-block-column"><!-- wp:paragraph -->',
        "<p>Right</p>\n<!-- /wp:paragraph --></div>\n<!-- /wp:column --></div>",
        "<!-- /wp:columns -->",
      ].join("\n"),
    );
    // Classic HTML keeps the content and the widths; without a stylesheet for them it stacks.
    const classic = wordpressConnector.render(
      doc,
      wordpressConnector.configSchema.parse({ format: "classic" }),
      helpers,
    ).payload as { content: string };
    expect(classic.content).toContain('<div class="column" data-type="column" data-width="40"');
    expect(classic.content).toContain("<p>Right</p>");
  });

  test("maps status, slug, categories, tags and the featured image from properties", async () => {
    const config = wordpressConnector.configSchema.parse({ status: "fromProperty" });
    const session = await wordpressConnector.open(ctx(), config);
    const media = await session.uploadAsset!({
      attachmentId: "x",
      filename: "cover.png",
      contentType: "image/png",
      sha256: "0".repeat(64),
      size: 3,
      bytes: new Uint8Array([1, 2, 3]),
    });
    const rendered = wordpressConnector.render(
      sampleDoc({
        properties: {
          status: "Published",
          slug: "my-post",
          categories: ["News", "Guides"],
          tags: "launch, beta",
          cover: "cover.png",
        },
      }),
      config,
      { ...helpers, assetId: (ref) => (ref === "cover.png" ? media.id : null) },
    );
    const [result] = await session.publish([
      { documentId: "d", externalId: null, rendered, files: [] },
    ]);
    const post = fake.posts.get(Number(result!.externalId))!;
    expect(post).toMatchObject({
      status: "publish",
      slug: "my-post",
      featured_media: Number(media.id),
    });
    expect(post.categories.map((id) => fake.terms.categories.get(id))).toEqual(["News", "Guides"]);
    expect(post.tags.map((id) => fake.terms.tags.get(id))).toEqual(["launch", "beta"]);
    // Existing terms are reused, not duplicated.
    await session.publish([
      { documentId: "d", externalId: result!.externalId, rendered, files: [] },
    ]);
    expect(fake.terms.categories.size).toBe(2);
    await session.close();
  });
});

describe("wordpress as a connected folder", () => {
  let fake: FakeWordPress;
  beforeAll(async () => {
    fake = await createFakeWordPress();
  });
  afterAll(() => fake.stop());

  const config = wordpressConnector.configSchema.parse({ root: "folder" });
  const ctx = () =>
    testContext({
      connector: wordpressConnector as never,
      settings: { siteUrl: fake.siteUrl },
      credentials: { username: fake.username, applicationPassword: fake.password },
    }) as Parameters<typeof wordpressConnector.open>[0];
  const create = async (body: Record<string, unknown>) => {
    const response = await fetch(`${fake.siteUrl}/wp-json/wp/v2/posts`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${fake.username}:${fake.password}`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return (await response.json()) as { id: number };
  };
  const paragraph = (text: string) =>
    `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->`;
  const rebase = (doc: ReturnType<typeof sampleDoc>, base: string) =>
    wordpressConnector.rebase!({
      rendered: wordpressConnector.render(doc, config, helpers),
      doc,
      base,
      config,
      render: (d) => wordpressConnector.render(d, config, helpers),
    });

  test("the root is the blog, and a page's status property decides whether it is live", () => {
    expect(wordpressConnector.rootIsContainer!(config)).toBe(true);
    const status = (properties: Record<string, unknown>) =>
      (
        wordpressConnector.render(sampleDoc({ properties }), config, helpers).payload as {
          fields: { status: string };
        }
      ).fields.status;
    // Moved in without a status: a draft, whatever the publication's own status says.
    expect(status({})).toBe("draft");
    expect(status({ status: "Published" })).toBe("publish");
    expect(status({ status: "scheduled" })).toBe("future");
  });

  test("lists every post, page by page, and imports each with its fields", async () => {
    const tag = fake.terms.tags.size + 1000;
    fake.terms.tags.set(tag, "launch");
    const first = await create({
      title: "Launch day",
      slug: "launch",
      status: "publish",
      excerpt: "It is here.",
      date_gmt: "2026-11-01T09:00:00",
      tags: [tag],
      content: paragraph("We launched."),
    });
    await create({ title: "Draft idea", status: "draft", content: paragraph("Maybe.") });
    for (let i = 0; i < 101; i++) await create({ title: `Filler ${i}`, status: "publish" });
    await create({ title: "In the bin", status: "trash" });
    const session = await wordpressConnector.open(ctx(), config);
    const remotes = await session.listRemote!();
    expect(remotes).toHaveLength(103);
    const launch = remotes.find((r) => r.externalId === String(first.id))!;
    expect(wordpressConnector.toDocument!(launch, config)).toEqual({
      title: "Launch day",
      markdown: "We launched.\n",
      properties: {
        status: "publish",
        slug: "launch",
        date: "2026-11-01T09:00:00Z",
        excerpt: "It is here.",
        tags: ["launch"],
      },
    });
    // A draft's date is WordPress's to set when it goes live.
    const draft = remotes.find((r) => r.content.includes("Draft idea"))!;
    expect(wordpressConnector.toDocument!(draft, config).properties).toEqual({ status: "draft" });
    await session.close();
  });

  test("an update sends only the fields the document changed, so wp-admin's stay", async () => {
    const tag = fake.terms.tags.size + 2000;
    fake.terms.tags.set(tag, "news");
    fake.terms.tags.set(tag + 1, "edited-in-wp-admin");
    const post = await create({
      title: "Fields",
      status: "publish",
      tags: [tag],
      content: `${paragraph("One.")}\n\n${paragraph("Two.")}`,
    });
    const session = await wordpressConnector.open(ctx(), config);
    const base = (await session.fetchRemote!({ documentId: "d", externalId: String(post.id) }))!;
    const made = wordpressConnector.toDocument!(base, config);
    // Unchanged: the post exactly, nothing to send.
    const same = rebase(
      sampleDoc({ title: made.title, properties: made.properties, markdown: made.markdown }),
      base.content,
    );
    expect(same.content).toBe(base.content);
    expect(wordpressConnector.hash(same)).toBe(base.hash);
    // Someone changes the tags in wp-admin; the document's body is edited before that is pulled.
    fake.edit(post.id, { tags: [tag + 1] });
    const edited = rebase(
      sampleDoc({
        title: made.title,
        properties: made.properties,
        markdown: made.markdown.replace("Two.", "Two, edited."),
      }),
      base.content,
    );
    expect((edited.payload as { send: string[] }).send).toEqual([]);
    await session.publish([
      { documentId: "d", externalId: String(post.id), rendered: edited, files: [] },
    ]);
    const after = fake.posts.get(post.id)!;
    expect(after.content).toBe(`${paragraph("One.")}\n\n${paragraph("Two, edited.")}`);
    expect(after.tags).toEqual([tag + 1]);
    // Tags removed in Lydie are cleared there.
    const cleared = rebase(
      sampleDoc({
        title: made.title,
        properties: { ...made.properties, tags: [] },
        markdown: made.markdown,
      }),
      base.content,
    );
    expect((cleared.payload as { send: string[] }).send).toEqual(["tags"]);
    await session.publish([
      { documentId: "d", externalId: String(post.id), rendered: cleared, files: [] },
    ]);
    expect(fake.posts.get(post.id)!.tags).toEqual([]);
    await session.close();
  });

  test("a status changed in wp-admin is a remote edit, and comes back as the property", async () => {
    const post = await create({ title: "Status", status: "draft", content: paragraph("Hi.") });
    const session = await wordpressConnector.open(ctx(), config);
    const before = (await session.fetchRemote!({ documentId: "d", externalId: String(post.id) }))!;
    fake.edit(post.id, { status: "publish" });
    const after = (await session.fetchRemote!({ documentId: "d", externalId: String(post.id) }))!;
    expect(after.hash).not.toBe(before.hash);
    expect(wordpressConnector.toDocument!(after, config).properties.status).toBe("publish");
    await session.close();
  });
});
