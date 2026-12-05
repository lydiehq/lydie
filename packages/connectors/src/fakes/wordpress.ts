// A local stand-in for a self-hosted WordPress site's REST API (wp/v2), with Application Password
// (Basic) auth. Shapes follow the REST API Handbook: posts and pages (create, update, read with
// context=edit, list by slug and status, delete to trash), media uploads from a raw body with
// Content-Disposition, categories and tags (term_exists on duplicates), users/me, and WordPress's
// error envelope { code, message, data: { status } }. Slugs are made unique with -2, -3 like
// wp_unique_post_slug. Lists are paged (per_page, page, X-WP-Total and X-WP-TotalPages), and
// `_embed=wp:term` adds the post's terms under `_embedded`, on any response.

export type FakePost = {
  id: number;
  type: "post" | "page";
  slug: string;
  status: string;
  title: string;
  content: string;
  excerpt: string;
  categories: number[];
  tags: number[];
  featured_media: number;
  date_gmt: string;
  modified_gmt: string;
};

export type FakeWordPress = {
  siteUrl: string;
  username: string;
  password: string;
  posts: Map<number, FakePost>;
  media: Array<{ id: number; filename: string; type: string; size: number; source_url: string }>;
  terms: { categories: Map<number, string>; tags: Map<number, string> };
  requests: Array<{ method: string; path: string; status: number }>;
  // Holds create requests after the post is stored, until released (crash tests).
  holdCreates(): { reached: Promise<void>; release(): void };
  // An edit made in wp-admin.
  edit(
    id: number,
    fields: Partial<
      Pick<FakePost, "title" | "content" | "excerpt" | "status" | "slug" | "tags" | "categories">
    >,
  ): void;
  stop(): Promise<void>;
};

export async function createFakeWordPress(options: { port?: number } = {}): Promise<FakeWordPress> {
  const username = "editor";
  const password = "abcd EFGH 1234 ijkl MNOP 5678";
  const posts = new Map<number, FakePost>();
  const media: FakeWordPress["media"] = [];
  const terms = { categories: new Map<number, string>(), tags: new Map<number, string>() };
  const requests: FakeWordPress["requests"] = [];
  let nextId = 100;
  let hold: { reached: () => void; gate: Promise<void> } | null = null;
  let siteUrl = "";

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const error = (
    code: string,
    message: string,
    status: number,
    extra: Record<string, unknown> = {},
  ) => json({ code, message, data: { status, ...extra } }, status);

  const now = () => new Date().toISOString().slice(0, 19);
  const slugify = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "post";
  const uniqueSlug = (slug: string, id: number | null) => {
    let candidate = slug;
    for (
      let n = 2;
      [...posts.values()].some((p) => p.slug === candidate && p.id !== id && p.status !== "trash");
      n++
    ) {
      candidate = `${slug}-${n}`;
    }
    return candidate;
  };
  const view = (p: FakePost, embed = false) => ({
    id: p.id,
    date: p.date_gmt,
    date_gmt: p.date_gmt,
    guid: { rendered: `${siteUrl}/?p=${p.id}`, raw: `${siteUrl}/?p=${p.id}` },
    modified: p.modified_gmt,
    modified_gmt: p.modified_gmt,
    slug: p.slug,
    status: p.status,
    type: p.type,
    link: p.status === "publish" ? `${siteUrl}/${p.slug}/` : `${siteUrl}/?p=${p.id}`,
    title: { raw: p.title, rendered: p.title },
    content: { raw: p.content, rendered: p.content, protected: false, block_version: 1 },
    excerpt: {
      raw: p.excerpt,
      rendered: p.excerpt ? `<p>${p.excerpt}</p>\n` : "",
      protected: false,
    },
    author: 1,
    featured_media: p.featured_media,
    categories: p.categories,
    tags: p.tags,
    ...(embed
      ? {
          _embedded: {
            "wp:term": [
              p.categories.map((id) => ({
                id,
                name: terms.categories.get(id),
                taxonomy: "category",
              })),
              p.tags.map((id) => ({ id, name: terms.tags.get(id), taxonomy: "post_tag" })),
            ],
          },
        }
      : {}),
  });

  const server = Bun.serve({
    port: options.port ?? 0,
    async fetch(request) {
      const url = new URL(request.url);
      const respond = async (): Promise<Response> => {
        const path = url.pathname.replace(/^\/wp-json\/wp\/v2/, "");
        if (!url.pathname.startsWith("/wp-json/wp/v2")) {
          return error(
            "rest_no_route",
            "No route was found matching the URL and request method.",
            404,
          );
        }
        const auth = request.headers.get("authorization");
        const expected = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
        if (auth !== expected) {
          return auth
            ? error(
                "incorrect_password",
                "The provided password is an invalid application password.",
                401,
              )
            : error(
                "rest_forbidden_context",
                "Sorry, you are not allowed to edit posts in this post type.",
                401,
              );
        }
        if (path === "/users/me") {
          return json({
            id: 1,
            name: "Editor",
            slug: username,
            capabilities: { publish_posts: true, upload_files: true, edit_posts: true },
          });
        }
        if (path === "/media" && request.method === "POST") {
          const disposition = request.headers.get("content-disposition") ?? "";
          const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1];
          if (!filename)
            return error(
              "rest_upload_no_content_disposition",
              "No Content-Disposition supplied.",
              400,
            );
          const bytes = new Uint8Array(await request.arrayBuffer());
          const id = nextId++;
          const item = {
            id,
            filename,
            type: request.headers.get("content-type") ?? "application/octet-stream",
            size: bytes.byteLength,
            source_url: `${siteUrl}/wp-content/uploads/2026/11/${filename}`,
          };
          media.push(item);
          return json(
            { id, source_url: item.source_url, media_type: "image", mime_type: item.type },
            201,
          );
        }
        const taxonomy = /^\/(categories|tags)$/.exec(path)?.[1] as
          | "categories"
          | "tags"
          | undefined;
        if (taxonomy) {
          const map = terms[taxonomy];
          if (request.method === "GET") {
            const search = (url.searchParams.get("search") ?? "").toLowerCase();
            return json(
              [...map]
                .filter(([, n]) => n.toLowerCase().includes(search))
                .map(([id, name]) => ({ id, name, slug: slugify(name) })),
            );
          }
          const { name } = (await request.json()) as { name: string };
          const existing = [...map].find(([, n]) => n.toLowerCase() === name.toLowerCase());
          if (existing)
            return error("term_exists", "A term with the name provided already exists.", 400, {
              term_id: existing[0],
            });
          const id = nextId++;
          map.set(id, name);
          return json({ id, name, slug: slugify(name) }, 201);
        }
        const match = /^\/(posts|pages)(?:\/(\d+))?$/.exec(path);
        if (!match)
          return error(
            "rest_no_route",
            "No route was found matching the URL and request method.",
            404,
          );
        const type = match[1] === "posts" ? "post" : "page";
        const embed = (url.searchParams.get("_embed") ?? "").includes("wp:term");
        const show = (p: FakePost) => view(p, embed && type === "post");
        const id = match[2] ? Number(match[2]) : null;
        if (id === null && request.method === "GET") {
          const slug = url.searchParams.get("slug");
          const statuses = (url.searchParams.get("status") ?? "publish").split(",");
          const perPage = Number(url.searchParams.get("per_page") ?? "10");
          const page = Number(url.searchParams.get("page") ?? "1");
          const all = [...posts.values()].filter(
            (p) => p.type === type && (!slug || p.slug === slug) && statuses.includes(p.status),
          );
          const response = json(all.slice((page - 1) * perPage, page * perPage).map(show));
          response.headers.set("x-wp-total", String(all.length));
          response.headers.set(
            "x-wp-totalpages",
            String(Math.max(1, Math.ceil(all.length / perPage))),
          );
          return response;
        }
        if (id === null && request.method === "POST") {
          const body = (await request.json()) as Partial<FakePost> & { title?: string };
          const created: FakePost = {
            id: nextId++,
            type,
            slug: uniqueSlug(body.slug || slugify(body.title ?? ""), null),
            status: body.status ?? "draft",
            title: body.title ?? "",
            content: body.content ?? "",
            excerpt: body.excerpt ?? "",
            categories: body.categories ?? [],
            tags: body.tags ?? [],
            featured_media: body.featured_media ?? 0,
            date_gmt: body.date_gmt ?? now(),
            modified_gmt: now(),
          };
          posts.set(created.id, created);
          if (hold) {
            const current = hold;
            hold = null;
            current.reached();
            await current.gate;
          }
          return json(show(created), 201);
        }
        const post = id === null ? undefined : posts.get(id);
        if (!post || post.type !== type)
          return error("rest_post_invalid_id", "Invalid post ID.", 404);
        if (request.method === "GET") return json(show(post));
        if (request.method === "DELETE") {
          if (url.searchParams.get("force") === "true") {
            posts.delete(post.id);
            return json({ deleted: true, previous: view(post) });
          }
          if (post.status === "trash")
            return error("rest_already_trashed", "The post has already been deleted.", 410);
          post.status = "trash";
          post.modified_gmt = now();
          return json(view(post));
        }
        if (request.method === "POST" || request.method === "PUT") {
          const body = (await request.json()) as Partial<FakePost>;
          Object.assign(post, {
            ...Object.fromEntries(Object.entries(body).filter(([k]) => k in post && k !== "id")),
            ...(body.slug ? { slug: uniqueSlug(body.slug, post.id) } : {}),
            modified_gmt: now(),
          });
          return json(show(post));
        }
        return error(
          "rest_no_route",
          "No route was found matching the URL and request method.",
          404,
        );
      };
      const response = await respond();
      requests.push({ method: request.method, path: url.pathname, status: response.status });
      return response;
    },
  });
  siteUrl = `http://localhost:${server.port}`;

  return {
    siteUrl,
    username,
    password,
    posts,
    media,
    terms,
    requests,
    holdCreates() {
      let reached!: () => void;
      let release!: () => void;
      const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      hold = { reached, gate };
      return { reached: reachedPromise, release };
    },
    edit(id, fields) {
      const post = posts.get(id);
      if (!post) throw new Error(`No post ${id}`);
      Object.assign(post, fields, { modified_gmt: now() });
    },
    async stop() {
      await server.stop(true);
    },
  };
}
