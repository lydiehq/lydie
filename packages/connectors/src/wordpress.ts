import { createHash } from "node:crypto";

import {
  boolProp,
  type Connector,
  type ConnectorContext,
  ConnectorError,
  contentDisposition,
  fromSiteMarkdown,
  frontmatter,
  httpError,
  listProp,
  type PublishItem,
  type PublishResult,
  type RemoteState,
  slugify,
  type SourceDocument,
  splitFrontmatter,
  stringProp,
  toHtml,
  toSiteMarkdown,
} from "@lydie/connectors-sdk";
import type { Node } from "prosemirror-model";
import { z } from "zod";

import {
  blockKey,
  contentToMarkdown,
  type DocBlock,
  markdownBlocks,
  opaqueFence,
  opaqueKey,
  rebaseBlocks,
  splitBlocks,
} from "./wordpress-blocks";

// Self-hosted WordPress through the core REST API (wp/v2) with an Application Password (Basic
// auth, WordPress 5.6+). Posts or pages are created once and updated in place; images go to the
// media library; categories and tags are matched by name and created when missing. Content is
// Gutenberg block markup (native blocks where one exists, a Custom HTML block otherwise), or
// classic HTML.
//
// Two-way: what is compared is a post's fields (title, slug, status, date, excerpt, terms) as a
// YAML head over its raw content. Remote edits are pulled back block by block
// (wordpress-blocks.ts), and an update keeps the post's own markup for every block and field the
// document did not change (`rebase`). With `root: "folder"` the publication is a connected folder
// for the blog: existing posts can be imported, and each page's `status` property decides
// whether it is live.

const Settings = z.object({
  siteUrl: z.url().describe("The site's address, e.g. https://blog.example.com"),
  // For sites without pretty permalinks: https://example.com/?rest_route=
  apiRoot: z.url().optional().describe("REST API root, if not <siteUrl>/wp-json"),
});

const Config = z.object({
  postType: z.enum(["posts", "pages"]).default("posts"),
  // `fromProperty` reads the document's `status` property (draft, publish/published, pending,
  // private, future/scheduled), and `draft: true` forces a draft. A connected folder always
  // reads the property, so a page moved in is a draft until its status says otherwise.
  status: z.enum(["draft", "publish", "pending", "private", "fromProperty"]).default("draft"),
  format: z.enum(["blocks", "classic"]).default("blocks"),
  // What unpublish does: back to draft (keeps the URL reserved) or move to the trash.
  unpublish: z.enum(["draft", "trash"]).default("draft"),
  // What the publication's root document is: a page like its subpages, or the blog itself (only
  // its subpages become posts, and posts already there can be imported).
  root: z.enum(["page", "folder"]).default("page"),
});

type Settings = z.infer<typeof Settings>;
type Config = z.infer<typeof Config>;

// What a post has besides its content. Terms are names; null means "not set here" (WordPress
// keeps what it has), [] clears them.
type Fields = {
  title: string;
  slug: string;
  status: string;
  // GMT, `2026-11-15T10:00:00`. Null for drafts, whose date WordPress sets when they go live.
  date: string | null;
  excerpt: string;
  categories: string[] | null;
  tags: string[] | null;
};

// `send`: the fields an update sets (the ones the document changed; the status always), every
// set field otherwise. `statusHashed`: the status is compared (see hashOf).
type Payload = {
  fields: Fields;
  content: string;
  statusHashed: boolean;
  featuredMedia?: number;
  send?: Array<keyof Fields>;
};

type WpTerm = { id: number; name: string; taxonomy: string };

type WpPost = {
  id: number;
  link: string;
  slug: string;
  status: string;
  date_gmt: string | null;
  title: { raw?: string; rendered: string };
  content: { raw?: string; rendered: string };
  excerpt: { raw?: string; rendered: string };
  categories?: number[];
  tags?: number[];
  _embedded?: { "wp:term"?: WpTerm[][] };
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const FLOATING = new Set(["draft", "pending", "auto-draft"]);

// What is compared on both sides. The date and the terms are left out: WordPress fills them in
// when a post has none (now, "Uncategorized"), and an edit to only them is pulled with the next
// edit to anything else. Updates send only fields the document changed, so they are not undone.
// The status counts only where a page's `status` property sets it (so a post published in
// wp-admin shows as published here); with a fixed status the publication decides it.
function hashOf(fields: Fields, body: string, withStatus: boolean): string {
  return sha256(
    JSON.stringify([
      fields.title,
      fields.slug,
      withStatus ? fields.status : null,
      fields.excerpt.trim(),
      body.trim(),
    ]),
  );
}

const statusFromProperty = (config: Config) =>
  config.root === "folder" || config.status === "fromProperty";

// The diffable text: the fields as a YAML head, then the raw content.
function diffable(fields: Fields, body: string): string {
  const head: Record<string, unknown> = {
    title: fields.title,
    slug: fields.slug,
    status: fields.status,
  };
  if (fields.date) head.date = `${fields.date}Z`;
  if (fields.excerpt.trim()) head.excerpt = fields.excerpt.trim();
  if (fields.categories?.length) head.categories = [...fields.categories].sort();
  if (fields.tags?.length) head.tags = [...fields.tags].sort();
  return `${frontmatter(head)}${body.trim()}\n`;
}

const list = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : null;

// The fields and raw content of a diffable text, or null for anything else.
function readContent(text: string): { fields: Fields; body: string } | null {
  const { properties, body } = splitFrontmatter(text);
  if (!properties || typeof properties.title !== "string") return null;
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  const date = str(properties.date).replace(/Z$/, "");
  return {
    fields: {
      title: properties.title,
      slug: str(properties.slug),
      status: str(properties.status) || "draft",
      date: date || null,
      excerpt: str(properties.excerpt),
      categories: list(properties.categories) ?? [],
      tags: list(properties.tags) ?? [],
    },
    body,
  };
}

function apiBase(settings: Settings): string {
  if (settings.apiRoot) return settings.apiRoot.replace(/\/$/, "");
  return `${settings.siteUrl.replace(/\/$/, "")}/wp-json`;
}

// `?rest_route=` roots take the path in the query string.
function endpoint(settings: Settings, path: string, query: Record<string, string> = {}): string {
  const base = apiBase(settings);
  const params = new URLSearchParams(query);
  if (base.includes("rest_route=")) {
    const [route = "", q] = path.split("?");
    return `${base}/wp/v2${route}${q ? `&${q}` : ""}${params.size ? `&${params.toString()}` : ""}`;
  }
  return `${base}/wp/v2${path}${params.size ? `?${params.toString()}` : ""}`;
}

function authHeader(ctx: ConnectorContext<Settings>): string {
  const { username, applicationPassword } = ctx.credentials;
  if (!username || !applicationPassword) {
    throw new ConnectorError("auth", "The connection needs a username and application password");
  }
  return `Basic ${Buffer.from(`${username}:${applicationPassword}`).toString("base64")}`;
}

async function request(
  ctx: ConnectorContext<Settings>,
  method: string,
  path: string,
  options: {
    query?: Record<string, string>;
    json?: unknown;
    body?: Uint8Array<ArrayBuffer> | string;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const response = await ctx.fetch(endpoint(ctx.settings, path, options.query), {
    method,
    headers: {
      authorization: authHeader(ctx),
      accept: "application/json",
      ...(options.json === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.json === undefined ? options.body : JSON.stringify(options.json),
  });
  if (!response.ok) throw await httpError(response, `WordPress ${method} ${path}`);
  return response;
}

async function wp<T>(
  ctx: ConnectorContext<Settings>,
  method: string,
  path: string,
  options: Parameters<typeof request>[3] = {},
): Promise<T> {
  return (await (await request(ctx, method, path, options)).json()) as T;
}

const STATUSES: Record<string, string> = {
  draft: "draft",
  publish: "publish",
  published: "publish",
  public: "publish",
  pending: "pending",
  review: "pending",
  private: "private",
  future: "future",
  scheduled: "future",
};

// Gutenberg markup for a top-level block, a column or a block in a column. Lists and quotes use
// the markup the block editor still accepts and upgrades on open (no inner list-item blocks).
// Columns become core Columns blocks, which keep their widths and stack on phones.
export function gutenberg(node: Node, html: string): string {
  const block = (name: string, inner: string, attrs?: Record<string, unknown>) =>
    `<!-- wp:${name}${attrs ? ` ${JSON.stringify(attrs)}` : ""} -->\n${inner}\n<!-- /wp:${name} -->`;
  const imageOnly = /^<p>(<img [^>]*>)<\/p>$/.exec(html);
  if (imageOnly) {
    return block("image", `<figure class="wp-block-image">${imageOnly[1]}</figure>`);
  }
  switch (node.type.name) {
    case "paragraph":
      return block("paragraph", html);
    case "heading": {
      const level = Number(node.attrs.level) || 2;
      const tagged = html.replace(/^<h(\d)>/, '<h$1 class="wp-block-heading">');
      return block("heading", tagged, level === 2 ? undefined : { level });
    }
    case "bulletList":
      return block("list", html);
    case "orderedList":
      return block("list", html, { ordered: true });
    case "blockquote":
      return block("quote", html.replace(/^<blockquote>/, '<blockquote class="wp-block-quote">'));
    case "codeBlock":
      return block("code", html.replace(/^<pre><code[^>]*>/, '<pre class="wp-block-code"><code>'));
    case "horizontalRule":
      return block("separator", '<hr class="wp-block-separator has-alpha-channel-opacity"/>');
    case "table":
      return block(
        "table",
        html
          .replace(/^<div[^>]*>/, '<figure class="wp-block-table">')
          .replace(/<\/div>$/, "</figure>"),
      );
    case "columnList":
      return block("columns", html.replace(/^<div[^>]*>/, '<div class="wp-block-columns">'));
    case "column": {
      const width = typeof node.attrs.width === "number" ? `${String(node.attrs.width)}%` : null;
      const open = `<div class="wp-block-column"${width ? ` style="flex-basis:${width}"` : ""}>`;
      return block("column", html.replace(/^<div[^>]*>/, open), width ? { width } : undefined);
    }
    default:
      return block("html", html);
  }
}

// The [rendered, source] pairs of the links in a body, in the form a pulled post reads back as
// (`[label](url)`, or the bare label of a link that resolves nowhere). Column rows are kept as
// rows here, so only links are recorded.
function linkRewrites(
  markdown: string,
  helpers: Parameters<typeof toSiteMarkdown>[1],
): Array<[string, string]> {
  return toSiteMarkdown(markdown, helpers).rewrites.filter(
    ([, source]) => !/^:{4,}columns[ \t]*\r?\n/.test(source),
  );
}

function renderFields(doc: SourceDocument, config: Config): Fields {
  const mode = statusFromProperty(config) ? "fromProperty" : config.status;
  let status: string = mode === "fromProperty" ? "draft" : mode;
  if (mode === "fromProperty") {
    status = STATUSES[(stringProp(doc, "status") ?? "draft").toLowerCase()] ?? "draft";
  }
  if (boolProp(doc, "draft") === true) status = "draft";
  const date = stringProp(doc, "date", "publishDate", "published");
  const parsed = date ? new Date(date) : null;
  const posts = config.postType === "posts";
  const categories = posts ? listProp(doc, "categories", "category") : [];
  const tags = posts ? listProp(doc, "tags") : [];
  return {
    title: doc.title,
    slug: stringProp(doc, "slug") ?? slugify(doc.title),
    status,
    date: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString().slice(0, 19) : null,
    excerpt: stringProp(doc, "excerpt", "description", "summary") ?? "",
    categories: categories.length ? categories : null,
    tags: tags.length ? tags : null,
  };
}

// A post's fields as a document's properties (import and pull).
function propertiesOf(fields: Fields, title: string): Record<string, unknown> {
  const properties: Record<string, unknown> = { status: fields.status };
  if (fields.slug && fields.slug !== slugify(title)) properties.slug = fields.slug;
  if (fields.date) properties.date = `${fields.date}Z`;
  if (fields.excerpt.trim()) properties.excerpt = fields.excerpt.trim();
  if (fields.categories?.length) properties.categories = fields.categories;
  if (fields.tags?.length) properties.tags = fields.tags;
  return properties;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const wordpressConnector: Connector<Settings, Config> = {
  id: "wordpress",
  name: "WordPress",
  description: "Publishes posts or pages to a self-hosted WordPress site, and keeps them in sync.",
  auth: [
    {
      type: "token",
      label: "Application password",
      fields: z.object({
        username: z.string().min(1),
        applicationPassword: z.string().min(8),
      }),
      hintField: "applicationPassword",
    },
  ],
  settingsSchema: Settings,
  configSchema: Config,
  capabilities: {
    format: "html",
    remoteState: true,
    pull: true,
    conflicts: "diverge",
    assets: "upload",
    unpublish: "draft",
    drafts: true,
    schedule: true,
  },
  rateLimit: { capacity: 30, refillPerMinute: 120 },

  async validate(ctx) {
    const me = await wp<{ name?: string; slug?: string; capabilities?: Record<string, boolean> }>(
      ctx,
      "GET",
      "/users/me",
      { query: { context: "edit" } },
    );
    const warnings: string[] = [];
    if (me.capabilities && !me.capabilities.publish_posts) {
      warnings.push("This user cannot publish posts; publications can only create drafts.");
    }
    if (me.capabilities && !me.capabilities.upload_files) {
      warnings.push("This user cannot upload media; images will be left out.");
    }
    return { account: me.slug ?? me.name ?? null, warnings };
  },

  render(doc, config, helpers) {
    const html = toHtml(doc.markdown, {
      ...helpers,
      mathDelimiters: true,
      ...(config.format === "blocks" ? { wrapBlock: gutenberg } : {}),
    });
    const cover = stringProp(doc, "cover", "image", "featuredImage");
    const coverId = cover ? helpers.assetId(cover) : null;
    const fields = renderFields(doc, config);
    const payload: Payload = {
      fields,
      content: html,
      statusHashed: statusFromProperty(config),
      ...(coverId ? { featuredMedia: Number(coverId) } : {}),
    };
    return {
      key: fields.slug,
      title: doc.title,
      payload,
      content: diffable(fields, html),
      rewrites: linkRewrites(doc.markdown, { ...helpers, callouts: "keep" }),
    };
  },

  hash(rendered) {
    const { fields, content, statusHashed } = rendered.payload as Payload;
    return hashOf(fields, content, statusHashed);
  },

  toSource(content, rewrites) {
    const read = readContent(content);
    if (!read)
      return { markdown: fromSiteMarkdown(contentToMarkdown(content), rewrites), properties: null };
    return {
      markdown: fromSiteMarkdown(contentToMarkdown(read.body), rewrites),
      properties: propertiesOf(read.fields, read.fields.title),
    };
  },

  rootIsContainer: (config) => config.root === "folder",

  toDocument(remote) {
    const read = readContent(remote.content);
    const fields = read?.fields;
    const title = fields?.title.trim() || fields?.slug || "Untitled";
    return {
      title,
      markdown: contentToMarkdown(read ? read.body : remote.content),
      properties: fields ? propertiesOf(fields, title) : {},
    };
  },

  // The post as it is, with only what the document changed: a field keeps the post's value
  // unless rendering the document as the post had it and rendering it now differ there, and a
  // block keeps the post's markup unless the document changed it (rebaseBlocks). So a pulled
  // edit renders back to exactly the post, and blocks Markdown cannot hold survive edits
  // elsewhere in the document.
  rebase({ rendered, doc, base, config, render }) {
    const remote = readContent(base);
    if (!remote) return rendered;
    const payload = rendered.payload as Payload;
    const then = this.toDocument!(
      { externalId: rendered.key, url: null, hash: "", content: base },
      config,
    );
    const before = (
      render({ ...doc, title: then.title, properties: then.properties, markdown: then.markdown })
        .payload as Payload
    ).fields;
    const now = payload.fields;
    const send: Array<keyof Fields> = [];
    const pick = <K extends keyof Fields>(key: K): Fields[K] => {
      if (same(before[key], now[key])) return remote.fields[key];
      send.push(key);
      return now[key];
    };
    const fields: Fields = {
      title: pick("title"),
      slug: pick("slug"),
      // What the publication says: its fixed status, or the page's property (which a pull keeps
      // in step with the post).
      status: now.status,
      date: pick("date"),
      excerpt: pick("excerpt"),
      // A list the document no longer has is cleared, not left as it is.
      categories: pick("categories") ?? (before.categories ? [] : null),
      tags: pick("tags") ?? (before.tags ? [] : null),
    };
    // A classic post (no blocks) stays classic: new blocks go in as plain HTML.
    const postBlocks = splitBlocks(remote.body);
    const classic =
      config.format === "classic" ||
      (postBlocks.length > 0 && postBlocks.every((b) => b.name === null));
    const blocks: DocBlock[] = markdownBlocks(doc.markdown).map((source) => {
      const rendered = (render({ ...doc, markdown: source }).payload as Payload).content;
      const html = classic ? rendered.replace(/<!-- \/?wp:[^>]*-->\n?/g, "") : rendered;
      const fenced = opaqueFence(source);
      return {
        key: fenced !== null ? opaqueKey(fenced) : splitBlocks(html).map(blockKey).join("\n\n"),
        html,
      };
    });
    const body = rebaseBlocks(remote.body, blocks);
    return {
      ...rendered,
      key: fields.slug,
      payload: { ...payload, fields, content: body, send } satisfies Payload,
      content: diffable(fields, body),
    };
  },

  async open(ctx, config) {
    const termIds = new Map<string, number>();
    const posts = config.postType === "posts";
    // Term names come embedded with each post.
    const embed: Record<string, string> = posts ? { _embed: "wp:term" } : {};

    async function termId(taxonomy: "categories" | "tags", name: string): Promise<number> {
      const cacheKey = `${taxonomy}:${name.toLowerCase()}`;
      const cached = termIds.get(cacheKey);
      if (cached !== undefined) return cached;
      const found = await wp<Array<{ id: number; name: string; slug: string }>>(
        ctx,
        "GET",
        `/${taxonomy}`,
        { query: { search: name, per_page: "100" } },
      );
      const match = found.find(
        (t) => t.name.toLowerCase() === name.toLowerCase() || t.slug === slugify(name),
      );
      let id = match?.id;
      if (id === undefined) {
        const response = await ctx.fetch(endpoint(ctx.settings, `/${taxonomy}`), {
          method: "POST",
          headers: { authorization: authHeader(ctx), "content-type": "application/json" },
          body: JSON.stringify({ name }),
        });
        if (response.ok) id = ((await response.json()) as { id: number }).id;
        else {
          const body = (await response
            .clone()
            .json()
            .catch(() => null)) as {
            code?: string;
            data?: { term_id?: number };
          } | null;
          if (body?.code === "term_exists" && body.data?.term_id) id = body.data.term_id;
          else throw await httpError(response, `WordPress create ${taxonomy}`);
        }
      }
      termIds.set(cacheKey, id);
      return id;
    }

    function terms(post: WpPost, taxonomy: "category" | "post_tag"): string[] | null {
      if (!posts) return null;
      const ids = (taxonomy === "category" ? post.categories : post.tags) ?? [];
      const known = (post._embedded?.["wp:term"] ?? []).flat();
      return ids
        .map((id) => known.find((t) => t.id === id && t.taxonomy === taxonomy)?.name)
        .filter((name): name is string => typeof name === "string")
        .sort();
    }

    function toRemote(post: WpPost): RemoteState | null {
      if (post.status === "trash") return null;
      const fields: Fields = {
        title: post.title.raw ?? post.title.rendered,
        slug: post.slug,
        status: post.status,
        date: FLOATING.has(post.status) || !post.date_gmt ? null : post.date_gmt.slice(0, 19),
        excerpt: post.excerpt.raw ?? "",
        categories: terms(post, "category"),
        tags: terms(post, "post_tag"),
      };
      const body = post.content.raw ?? post.content.rendered;
      return {
        externalId: String(post.id),
        url: post.link,
        hash: hashOf(fields, body, statusFromProperty(config)),
        content: diffable(fields, body),
      };
    }

    async function body(item: PublishItem): Promise<Record<string, unknown>> {
      const { fields, content, featuredMedia, send } = item.rendered.payload as Payload;
      const sends = (key: keyof Fields) => !send || send.includes(key);
      const ids = async (taxonomy: "categories" | "tags", names: string[] | null) =>
        names === null || !posts
          ? {}
          : { [taxonomy]: await Promise.all(names.map((n) => termId(taxonomy, n))) };
      return {
        content,
        ...(sends("title") ? { title: fields.title } : {}),
        ...(sends("slug") ? { slug: fields.slug } : {}),
        status: fields.status,
        ...(sends("excerpt") ? { excerpt: fields.excerpt } : {}),
        ...(sends("date") && fields.date ? { date_gmt: fields.date } : {}),
        ...(sends("categories") ? await ids("categories", fields.categories) : {}),
        ...(sends("tags") ? await ids("tags", fields.tags) : {}),
        ...(featuredMedia ? { featured_media: featuredMedia } : {}),
      };
    }

    return {
      async fetchRemote(item) {
        try {
          const post = await wp<WpPost>(ctx, "GET", `/${config.postType}/${item.externalId}`, {
            query: { context: "edit", ...embed },
          });
          return toRemote(post);
        } catch (error) {
          if (error instanceof ConnectorError && error.kind === "not_found") return null;
          throw error;
        }
      },

      async listRemote() {
        const out: RemoteState[] = [];
        for (let page = 1; ; page++) {
          const response = await request(ctx, "GET", `/${config.postType}`, {
            query: {
              context: "edit",
              status: "publish,future,draft,pending,private",
              per_page: "100",
              page: String(page),
              orderby: "date",
              order: "asc",
              ...embed,
            },
          });
          for (const post of (await response.json()) as WpPost[]) {
            const remote = toRemote(post);
            if (remote) out.push(remote);
          }
          const pages = Number(response.headers.get("x-wp-totalpages") ?? "1");
          if (!Number.isFinite(pages) || page >= pages) break;
        }
        return out;
      },

      async findExisting(item) {
        const { fields } = item.rendered.payload as Payload;
        const found = await wp<WpPost[]>(ctx, "GET", `/${config.postType}`, {
          query: {
            slug: fields.slug,
            status: "publish,future,draft,pending,private",
            context: "edit",
            ...embed,
          },
        });
        const post = found[0];
        return post ? toRemote(post) : null;
      },

      async uploadAsset(asset) {
        const media = await wp<{ id: number; source_url: string }>(ctx, "POST", "/media", {
          body: new Uint8Array(asset.bytes),
          headers: {
            "content-type": asset.contentType,
            "content-disposition": contentDisposition("attachment", asset.filename),
          },
        });
        return { id: String(media.id), url: media.source_url };
      },

      async publish(items) {
        const results: PublishResult[] = [];
        for (const item of items) {
          const path = item.externalId
            ? `/${config.postType}/${item.externalId}`
            : `/${config.postType}`;
          const post = await wp<WpPost>(ctx, "POST", path, {
            json: await body(item),
            query: { context: "edit", ...embed },
          });
          const remote = toRemote(post);
          results.push({
            documentId: item.documentId,
            externalId: String(post.id),
            url: post.link,
            remoteHash: remote?.hash ?? "",
          });
        }
        return results;
      },

      async unpublish(items) {
        for (const item of items) {
          const path = `/${config.postType}/${item.externalId}`;
          try {
            if (config.unpublish === "trash") await wp(ctx, "DELETE", path);
            else await wp(ctx, "POST", path, { json: { status: "draft" } });
          } catch (error) {
            // Already gone is what we wanted.
            if (!(error instanceof ConnectorError && error.kind === "not_found")) throw error;
          }
        }
      },

      async close() {},
    };
  },
};
