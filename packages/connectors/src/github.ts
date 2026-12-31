import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";

import {
  type AssetRef,
  boolProp,
  type Connector,
  type ConnectorContext,
  ConnectorError,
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
  toSiteMarkdown,
} from "@lydie/connectors-sdk";
import YAML from "yaml";
import { z } from "zod";

// Git sync for static sites and docs repositories: each document is a Markdown file with
// frontmatter, committed to a branch over HTTPS with a token (GitHub personal access token or
// OAuth token; any git host works with `remoteUrl`). One run is one commit. Attachments are
// committed next to the content under content-addressed names. A file edited in the repository
// since our last commit is detected by its blob hash: if the document did not change it is pulled
// back into the document; if both changed, our version goes to a branch with a pull request and
// the publication waits (never a force-push to the branch people publish from).
//
// Git runs as a subprocess on a shallow clone in a temporary directory. The token is passed as an
// HTTP header through GIT_CONFIG_* environment variables, never in argv or the remote URL.

const Settings = z.object({
  repository: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name")
    .optional()
    .describe("GitHub repository, owner/name."),
  branch: z
    .string()
    // Git would read a leading dash as an option.
    .regex(/^[\w./][\w./-]*$/)
    .default("main"),
  // Any git remote instead of GitHub (GitLab, Gitea, a self-hosted server). https only in
  // production.
  remoteUrl: z.string().optional(),
  // GitHub Enterprise Server: https://ghe.example.com/api/v3
  apiUrl: z.url().optional(),
  commitAuthor: z
    .enum(["publisher", "lydie", "custom"])
    .default("publisher")
    .describe(
      "Who commits are authored by: the person who published, Lydie, or the name and email below.",
    ),
  authorName: z.string().trim().min(1).max(100).optional().describe("For the custom author."),
  authorEmail: z.email().optional().describe("For the custom author."),
  commitPrefix: z
    .string()
    .max(40)
    .optional()
    .describe("Goes before every commit message, for example “docs:”."),
});

const LYDIE_AUTHOR = { name: "Lydie", email: "publish@lydie.co" };

// Who a commit is authored by (the committer is always Lydie, so its commits can be told apart).
function authorOf(ctx: ConnectorContext<Settings>): { name: string; email: string } {
  const { commitAuthor, authorName, authorEmail } = ctx.settings;
  if (commitAuthor === "lydie") return LYDIE_AUTHOR;
  if (commitAuthor === "custom") {
    if (!authorName || !authorEmail) {
      throw new ConnectorError("invalid", "Set an author name and email for the custom author");
    }
    return { name: authorName, email: authorEmail };
  }
  return ctx.author;
}

// Frontmatter values a document's properties can hold.
function representable(properties: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    const scalar =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (scalar || (Array.isArray(value) && value.every((v) => typeof v === "string"))) {
      out[key] = value;
    }
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// A file's frontmatter block as written (with the blank lines after it) and what follows.
function splitHead(text: string): { head: string; yaml: string; gap: string; body: string } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)((?:[ \t]*\r?\n)*)/.exec(text);
  if (!match) return null;
  return { head: match[0], yaml: match[1]!, gap: match[2]!, body: text.slice(match[0].length) };
}

const PRESETS = {
  plain: {
    contentDir: "docs",
    assetsDir: "docs/assets",
    assetsUrl: null,
    urlPattern: null,
    callouts: "keep",
  },
  astro: {
    contentDir: "src/content/blog",
    assetsDir: "public/images/lydie",
    assetsUrl: "/images/lydie",
    urlPattern: "/blog/{slug}/",
    callouts: "keep",
  },
  hugo: {
    contentDir: "content/posts",
    assetsDir: "static/images/lydie",
    assetsUrl: "/images/lydie",
    urlPattern: "/posts/{slug}/",
    callouts: "keep",
  },
  jekyll: {
    contentDir: "_posts",
    assetsDir: "assets/images/lydie",
    assetsUrl: "/assets/images/lydie",
    urlPattern: "/{yyyy}/{mm}/{dd}/{slug}.html",
    callouts: "keep",
  },
  docusaurus: {
    contentDir: "docs",
    assetsDir: "static/img/lydie",
    assetsUrl: "/img/lydie",
    urlPattern: "/docs/{slug}",
    callouts: "admonitions",
  },
} as const;

const Config = z.object({
  preset: z.enum(["plain", "astro", "hugo", "jekyll", "docusaurus"]).default("plain"),
  contentDir: z
    .string()
    .regex(/^[\w./-]+$/)
    .optional(),
  assetsDir: z
    .string()
    .regex(/^[\w./-]+$/)
    .optional(),
  // URL prefix the site serves assetsDir from ("/images/lydie").
  assetsUrl: z.string().optional(),
  // Site path of a document: {slug}, {yyyy}, {mm}, {dd}.
  urlPattern: z.string().optional(),
  // The site's address, for absolute links in the run log and publication.
  siteUrl: z.url().optional(),
  extension: z.enum(["md", "mdx"]).default("md"),
  // Subpages go in folders named after their parent's slug.
  nested: z.boolean().default(false),
  // Extra property → frontmatter key renames, applied after the preset's.
  fields: z.record(z.string(), z.string()).default({}),
  // Copy every other property into the frontmatter as is.
  includeProperties: z.boolean().default(true),
  // What the publication's root document is: a page like its subpages, or the content folder
  // itself (only its subpages become files, and files already there can be imported).
  root: z.enum(["page", "folder"]).default("page"),
});

type Settings = z.infer<typeof Settings>;
type Config = z.infer<typeof Config>;

function preset(config: Config) {
  const base = PRESETS[config.preset];
  return {
    contentDir: config.contentDir ?? base.contentDir,
    assetsDir: config.assetsDir ?? base.assetsDir,
    assetsUrl: config.assetsUrl ?? base.assetsUrl,
    urlPattern: config.urlPattern ?? base.urlPattern,
    callouts: base.callouts,
  };
}

const sha1Blob = (bytes: Uint8Array) =>
  createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

const utf8 = (text: string) => new TextEncoder().encode(text);

function docDate(doc: SourceDocument): Date {
  const raw = stringProp(doc, "date", "publishDate", "pubDate", "published");
  const parsed = raw ? new Date(raw) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(doc.createdAt);
}

const ymd = (date: Date) => date.toISOString().slice(0, 10);

function slugOf(doc: SourceDocument): string {
  return stringProp(doc, "slug") ?? slugify(doc.title);
}

function filePath(doc: SourceDocument, config: Config): string {
  const { contentDir } = preset(config);
  const slug = slugOf(doc);
  const name = config.preset === "jekyll" ? `${ymd(docDate(doc))}-${slug}` : slug;
  const folders = config.nested ? doc.parentSlugs : [];
  return posix.join(contentDir, ...folders, `${name}.${config.extension}`);
}

function sitePath(doc: SourceDocument, config: Config): string {
  const { urlPattern } = preset(config);
  // Plain repositories link file to file; GitHub resolves "/" from the repository root.
  if (!urlPattern) return `/${filePath(doc, config)}`;
  const date = docDate(doc);
  const slug = config.nested ? [...doc.parentSlugs, slugOf(doc)].join("/") : slugOf(doc);
  return urlPattern
    .replace("{slug}", slug)
    .replace("{yyyy}", date.toISOString().slice(0, 4))
    .replace("{mm}", date.toISOString().slice(5, 7))
    .replace("{dd}", date.toISOString().slice(8, 10));
}

// Frontmatter per preset: the fields each generator's default templates read.
function fields(
  doc: SourceDocument,
  config: Config,
  helpers: { assetUrl(ref: string): string | null },
) {
  const description = stringProp(doc, "description", "excerpt", "summary");
  const tags = listProp(doc, "tags");
  const categories = listProp(doc, "categories", "category");
  const draft = boolProp(doc, "draft");
  const date = docDate(doc).toISOString();
  const updated = doc.updatedAt;
  const cover = stringProp(doc, "cover", "image", "heroImage");
  const coverUrl = cover ? helpers.assetUrl(cover) : null;
  const mapped: Record<string, unknown> = { title: doc.title };
  // Properties these fields are made from, so they are not copied again.
  const used = new Set([
    "title",
    "description",
    "excerpt",
    "summary",
    "tags",
    "categories",
    "category",
    "draft",
    "date",
    "publishDate",
    "pubDate",
    "published",
    "cover",
    "image",
    "heroImage",
    "slug",
  ]);
  switch (config.preset) {
    case "astro":
      Object.assign(mapped, {
        description,
        pubDate: date,
        updatedDate: updated,
        heroImage: coverUrl ?? undefined,
        tags: tags.length ? tags : undefined,
        draft,
      });
      break;
    case "hugo":
      Object.assign(mapped, {
        date,
        lastmod: updated,
        draft,
        description,
        slug: stringProp(doc, "slug"),
        tags: tags.length ? tags : undefined,
        categories: categories.length ? categories : undefined,
        images: coverUrl ? [coverUrl] : undefined,
      });
      break;
    case "jekyll":
      Object.assign(mapped, {
        layout: stringProp(doc, "layout") ?? "post",
        date: date.replace("T", " ").replace(/\.\d+Z$/, " +0000"),
        description,
        tags: tags.length ? tags : undefined,
        categories: categories.length ? categories : undefined,
        image: coverUrl ?? undefined,
        published: draft === true ? false : undefined,
      });
      used.add("layout");
      break;
    case "docusaurus":
      Object.assign(mapped, {
        description,
        slug: stringProp(doc, "slug") ? `/${stringProp(doc, "slug")}` : undefined,
        sidebar_position: doc.properties.position ?? doc.properties.order ?? undefined,
        tags: tags.length ? tags : undefined,
        draft,
        image: coverUrl ?? undefined,
      });
      used.add("position").add("order");
      break;
    case "plain":
      Object.assign(mapped, {
        description,
        date,
        tags: tags.length ? tags : undefined,
        draft,
      });
      break;
  }
  if (config.includeProperties) {
    for (const [key, value] of Object.entries(doc.properties)) {
      if (!used.has(key) && !(key in mapped)) mapped[key] = value;
    }
  }
  for (const [from, to] of Object.entries(config.fields)) {
    const value = doc.properties[from];
    if (value !== undefined) {
      if (mapped[from] === value) delete mapped[from];
      mapped[to] = value;
    }
  }
  return mapped;
}

function remoteUrl(settings: Settings): string {
  if (settings.remoteUrl) return settings.remoteUrl;
  if (!settings.repository) {
    throw new ConnectorError("invalid", "Set a repository (owner/name) or a remote URL");
  }
  return `https://github.com/${settings.repository}.git`;
}

function token(ctx: ConnectorContext<Settings>): string | undefined {
  return ctx.credentials.token ?? ctx.credentials.accessToken;
}

async function checkRemote(ctx: ConnectorContext<Settings>, url: string): Promise<void> {
  if (url.startsWith("-")) throw new ConnectorError("invalid", "Invalid remote URL");
  if (url.startsWith("https://")) return ctx.assertUrl(url);
  if (ctx.allowLocal && /^(file:\/\/|http:\/\/)/.test(url)) {
    if (url.startsWith("http://")) await ctx.assertUrl(url);
    return;
  }
  throw new ConnectorError("invalid", "Git remotes must be https URLs");
}

type Git = (args: string[], options?: { allowFail?: boolean }) => Promise<string>;

// Without SystemRoot a process on Windows cannot open sockets; git and what it starts also look for
// the temporary folder and the command interpreter.
export function windowsEnv(from: NodeJS.ProcessEnv, platform = process.platform) {
  const env: Record<string, string> = {};
  if (platform !== "win32") return env;
  for (const name of ["SystemRoot", "TEMP", "TMP", "ComSpec"]) {
    const value = from[name];
    if (value) env[name] = value;
  }
  return env;
}

function gitRunner(ctx: ConnectorContext<Settings>, cwd: string): Git {
  const secret = token(ctx);
  const env: Record<string, string> = {
    ...windowsEnv(process.env),
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: cwd,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: ctx.allowLocal ? "https:http:file" : "https",
    GIT_AUTHOR_NAME: authorOf(ctx).name,
    GIT_AUTHOR_EMAIL: authorOf(ctx).email,
    GIT_COMMITTER_NAME: LYDIE_AUTHOR.name,
    GIT_COMMITTER_EMAIL: LYDIE_AUTHOR.email,
    GIT_CONFIG_COUNT: "5",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "http.extraHeader",
    GIT_CONFIG_VALUE_1: secret
      ? `Authorization: Basic ${Buffer.from(`x-access-token:${secret}`).toString("base64")}`
      : "X-Lydie: 1",
    // After a fetch git detaches a background gc/maintenance that outlives it. In a container
    // whose PID 1 does not reap orphans, each one stays a zombie until the pid limit is hit.
    GIT_CONFIG_KEY_2: "maintenance.auto",
    GIT_CONFIG_VALUE_2: "false",
    GIT_CONFIG_KEY_3: "gc.auto",
    GIT_CONFIG_VALUE_3: "0",
    // A symbolic link is checked out as a file that holds its target: followed, one to
    // /proc/self/environ would bring this machine's secrets into a document.
    GIT_CONFIG_KEY_4: "core.symlinks",
    GIT_CONFIG_VALUE_4: "false",
  };
  return async (args, options = {}) => {
    const { code, stdout, stderr } = await spawnGit(args, cwd, env, ctx.signal);
    if (code !== 0 && !options.allowFail) throw gitError(args, stderr);
    return code === 0 ? stdout : "";
  };
}

// node:child_process rather than Bun.spawn, so the connector also runs under Node (the desktop
// app's main process). Aborting kills git; a killed git exits with a null code, which fails.
function spawnGit(
  args: string[],
  cwd: string,
  env: Record<string, string>,
  signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const onAbort = () => child.kill();
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function gitError(args: string[], stderr: string): ConnectorError {
  const message = `git ${args[0]} failed: ${stderr.trim().split("\n").slice(-3).join(" ")}`;
  if (/Authentication failed|could not read Username|403|401|Permission denied/i.test(stderr)) {
    return new ConnectorError("auth", message);
  }
  if (/not found|does not exist|Repository not found/i.test(stderr)) {
    return new ConnectorError("not_found", message);
  }
  if (/\[rejected\]|non-fast-forward|fetch first|failed to push some refs/i.test(stderr)) {
    // Someone pushed between our fetch and push: run again from the new head.
    return new ConnectorError("conflict", message, { retryable: true, retryAfterMs: 1000 });
  }
  if (/Could not resolve host|timed out|Connection refused|unable to access/i.test(stderr)) {
    return new ConnectorError("network", message);
  }
  return new ConnectorError("remote", message);
}

async function githubApi<T>(
  ctx: ConnectorContext<Settings>,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const base = (ctx.settings.apiUrl ?? ctx.host.githubApiUrl ?? "https://api.github.com").replace(
    /\/$/,
    "",
  );
  const secret = token(ctx);
  const response = await ctx.fetch(`${base}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "Lydie",
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw await httpError(response, `GitHub ${method} ${path}`);
  return (await response.json()) as T;
}

export const githubConnector: Connector<Settings, Config> = {
  id: "github",
  name: "GitHub",
  description:
    "Commits documents as Markdown with frontmatter to a repository (Astro, Hugo, Jekyll, Docusaurus or plain), and brings edits made there back.",
  auth: [
    {
      type: "token",
      label: "Personal access token",
      fields: z.object({ token: z.string().min(8) }),
      hintField: "token",
    },
    {
      type: "oauth2",
      label: "Sign in with GitHub",
      authorizePath: "/login/oauth/authorize",
      tokenPath: "/login/oauth/access_token",
      scopes: ["repo"],
      pkce: true,
    },
  ],
  settingsSchema: Settings,
  configSchema: Config,
  capabilities: {
    format: "markdown",
    remoteState: true,
    pull: true,
    conflicts: "pullRequest",
    assets: "files",
    unpublish: "delete",
    drafts: false,
    schedule: false,
  },
  // GitHub allows 5,000 REST requests an hour per token; git itself is not counted the same way.
  rateLimit: { capacity: 20, refillPerMinute: 60 },

  async validate(ctx) {
    authorOf(ctx);
    const url = remoteUrl(ctx.settings);
    await checkRemote(ctx, url);
    const dir = await mkdtemp(join(tmpdir(), "lydie-git-"));
    try {
      const git = gitRunner(ctx, dir);
      await git(["ls-remote", "--heads", "--", url]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    if (!ctx.settings.repository || !token(ctx)) return { account: null };
    const [user, repo] = await Promise.all([
      githubApi<{ login: string }>(ctx, "GET", "/user"),
      githubApi<{ permissions?: { push?: boolean } }>(
        ctx,
        "GET",
        `/repos/${ctx.settings.repository}`,
      ),
    ]);
    return {
      account: user.login,
      warnings:
        repo.permissions && !repo.permissions.push
          ? ["This token cannot push to the repository."]
          : [],
    };
  },

  assetTarget(asset: AssetRef, config) {
    const { assetsDir, assetsUrl } = preset(config);
    const dot = asset.filename.lastIndexOf(".");
    const stem = slugify(dot > 0 ? asset.filename.slice(0, dot) : asset.filename);
    const ext =
      dot > 0
        ? asset.filename
            .slice(dot)
            .toLowerCase()
            .replace(/[^.a-z0-9]/g, "")
        : "";
    const name = `${asset.sha256.slice(0, 12)}-${stem}${ext}`;
    const path = posix.join(assetsDir, name);
    return { path, url: assetsUrl ? `${assetsUrl.replace(/\/$/, "")}/${name}` : `/${path}` };
  },

  plannedUrl(doc, config) {
    const path = sitePath(doc, config);
    return config.siteUrl && preset(config).urlPattern
      ? new URL(path, config.siteUrl).toString()
      : path;
  },

  render(doc, config, helpers) {
    const { text, rewrites } = toSiteMarkdown(doc.markdown, {
      ...helpers,
      callouts: preset(config).callouts,
    });
    const head = frontmatter(fields(doc, config, helpers));
    const content = head + text.replace(/^\n+/, "").replace(/\n*$/, "\n");
    return {
      key: filePath(doc, config),
      title: doc.title,
      payload: { path: filePath(doc, config), sitePath: sitePath(doc, config) },
      content,
      rewrites,
    };
  },

  hash: (rendered) => sha1Blob(utf8(rendered.content)),

  toSource(content, rewrites) {
    const { properties, body } = splitFrontmatter(content);
    return { markdown: fromSiteMarkdown(body, rewrites), properties };
  },

  rootIsContainer: (config) => config.root === "folder",

  toDocument(remote, config) {
    const { properties, body } = splitFrontmatter(remote.content);
    const { title: rawTitle, ...rest } = properties ?? {};
    const file = posix.basename(remote.externalId).replace(/\.[^.]+$/, "");
    // Jekyll names posts `2026-11-15-slug.md`; the date goes back in from the `date` property.
    const dated = config.preset === "jekyll" ? /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(file) : null;
    const slug = dated ? dated[2]! : file;
    // The frontmatter's title, else the heading the file opens with, else its name.
    const heading = /^\s*# +(.+?)\s*#*\s*$/m.exec(body.trimStart().split(/\r?\n/, 1)[0] ?? "");
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle.trim()
        : (heading?.[1]?.trim() ?? slug);
    const props: Record<string, unknown> = representable(rest);
    if (dated && props.date === undefined) props.date = dated[1];
    // Docusaurus writes the slug as a path ("/intro"); here it names the file.
    if (typeof props.slug === "string") props.slug = props.slug.replace(/^\/+/, "");
    // The file keeps its name: without a slug it would be renamed after the title.
    if (slugify(title) !== slug && !props.slug) props.slug = slug;
    // Nested: the file's directories under the content folder become folder documents, named
    // as the directories are, so the file renders back to the same path.
    const { contentDir } = preset(config);
    const inside = posix.relative(contentDir, posix.dirname(remote.externalId));
    const folders =
      config.nested && inside && !inside.startsWith("..")
        ? inside.split("/").map((name, i, all) => ({
            title: name,
            externalId: `${posix.join(contentDir, ...all.slice(0, i + 1))}/`,
            properties: slugify(name) === name ? {} : { slug: name },
          }))
        : [];
    return { title, markdown: fromSiteMarkdown(body, []), properties: props, folders };
  },

  // The file as it is, with only what changed in the document changed: the frontmatter block is
  // kept as written, and the keys that differ between rendering the document as the file had
  // it and rendering it now are set or removed. So a body edit touches no frontmatter, a file
  // without a title or date does not get one, and a pulled edit renders back to the same bytes.
  rebase({ rendered, doc, base, config, render }) {
    const then = this.toDocument!(
      { externalId: rendered.key, url: null, hash: "", content: base },
      config,
    );
    const renderedThen = splitFrontmatter(
      render({ ...doc, title: then.title, properties: then.properties, markdown: then.markdown })
        .content,
    );
    const before = renderedThen.properties ?? {};
    const now = splitFrontmatter(rendered.content);
    const after = now.properties ?? {};
    const head = splitHead(base);
    const file = head ? YAML.parseDocument(head.yaml) : new YAML.Document({});
    // Frontmatter that is not a readable mapping: nothing to keep, write the rendering.
    if (file.errors.length > 0 || !YAML.isMap(file.contents)) return rendered;
    let changed = false;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[key], after[key])) continue;
      changed = true;
      if (after[key] === undefined) file.delete(key);
      else file.set(key, after[key]);
    }
    const empty = (file.contents as YAML.YAMLMap).items.length === 0;
    const front = !changed
      ? (head?.head ?? "")
      : empty
        ? ""
        : // Untouched keys keep their text; inline lists keep the file's spacing, [a, b] or [ a, b ].
          `---\n${file.toString({ lineWidth: 0, flowCollectionPadding: /[[{] /.test(head?.yaml ?? "") }).trimEnd()}\n---\n${head ? head.gap : "\n"}`;
    // The body as the file has it, unless the document's own text changed: what rendering does
    // to links and the like is the same before and now, and is not a reason to rewrite a file.
    const was = head ? head.body : base;
    const untouched =
      doc.markdown.trimEnd() === then.markdown.trimEnd() ||
      now.body.trimEnd() === was.trimEnd() ||
      now.body === renderedThen.body;
    const body = untouched ? was : now.body;
    return { ...rendered, content: front + body };
  },

  async open(ctx, config) {
    const url = remoteUrl(ctx.settings);
    await checkRemote(ctx, url);
    const branch = ctx.settings.branch;
    const dir = await mkdtemp(join(tmpdir(), "lydie-git-"));
    let git: Git;
    let head: string | null = null;
    // No session to close when opening fails.
    try {
      git = gitRunner(ctx, dir);
      await git(["init", "-q", "-b", branch]);
      await git(["remote", "add", "origin", "--", url]);
      // Only the folders a publication touches are checked out, and file contents are fetched as
      // they are needed: a documentation folder of a large site repository takes seconds, not the
      // whole site. Hosts without partial clone ignore the filter and send everything.
      await git(["config", "remote.origin.promisor", "true"]);
      await git(["config", "remote.origin.partialclonefilter", "blob:none"]);
      await git(["sparse-checkout", "set", preset(config).contentDir, preset(config).assetsDir]);
      const heads = await git(["ls-remote", "--heads", "--", url, `refs/heads/${branch}`]);
      if (heads.trim()) {
        await git([
          "fetch",
          "-q",
          "--depth=1",
          "--filter=blob:none",
          "origin",
          `refs/heads/${branch}`,
        ]);
        await git(["reset", "-q", "--hard", "FETCH_HEAD"]);
        head = (await git(["rev-parse", "HEAD"])).trim();
      }
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }

    const checkedOut = [preset(config).contentDir, preset(config).assetsDir];
    const isOutside = (path: string) => path.startsWith("/") || path.split("/").includes("..");
    const read = async (path: string): Promise<Uint8Array | null> => {
      if (isOutside(path)) return null;
      try {
        return new Uint8Array(await readFile(join(dir, path)));
      } catch {
        // Not on disk: gone, unless it lies outside the folders checked out (a publication whose
        // content folder was changed), where the commit still has it.
        if (!head || checkedOut.some((d) => path === d || path.startsWith(`${d}/`))) return null;
        const listed = await git(["ls-tree", "--name-only", "HEAD", "--", path], {
          allowFail: true,
        });
        if (!listed.trim()) return null;
        return utf8(await git(["show", `HEAD:${path}`]));
      }
    };
    const remoteState = async (path: string): Promise<RemoteState | null> => {
      const bytes = await read(path);
      if (!bytes) return null;
      return {
        externalId: path,
        url: blobUrl(path),
        hash: sha1Blob(bytes),
        content: new TextDecoder().decode(bytes),
      };
    };
    const blobUrl = (path: string) =>
      ctx.settings.repository
        ? `https://github.com/${ctx.settings.repository}/blob/${branch}/${path}`
        : null;
    const itemUrl = (item: PublishItem) => {
      const site = (item.rendered.payload as { sitePath: string }).sitePath;
      return config.siteUrl && preset(config).urlPattern
        ? new URL(site, config.siteUrl).toString()
        : blobUrl(item.rendered.key);
    };
    const writeFiles = async (item: PublishItem) => {
      const files = [
        { path: item.rendered.key, bytes: utf8(item.rendered.content) },
        ...item.files,
      ];
      for (const file of files) {
        if (isOutside(file.path)) {
          throw new ConnectorError("invalid", `Refusing to write ${file.path}`);
        }
        await mkdir(dirname(join(dir, file.path)), { recursive: true });
        await writeFile(join(dir, file.path), file.bytes);
      }
      return files.map((f) => f.path);
    };
    const prefix = ctx.settings.commitPrefix?.trim();
    const commitAndPush = async (message: string, ref: string, force = false) => {
      const staged = await git(["diff", "--cached", "--name-only"]);
      if (!staged.trim()) return false;
      await git(["commit", "-q", "-m", prefix ? `${prefix} ${message}` : message]);
      await git(["push", "-q", ...(force ? ["--force"] : []), "origin", `HEAD:refs/heads/${ref}`]);
      return true;
    };

    return {
      async fetchRemote(item) {
        return remoteState(item.externalId);
      },

      async findExisting(item) {
        return remoteState(item.rendered.key);
      },

      // The content folder's files with the publication's extension (its subfolders too when
      // subpages are nested), from the clone.
      async listRemote() {
        const { contentDir } = preset(config);
        const listed = await git([
          "ls-files",
          "-z",
          "--stage",
          "--",
          config.nested ? contentDir : `:(glob)${contentDir}/*`,
        ]);
        const out: RemoteState[] = [];
        for (const entry of listed.split("\0")) {
          // `<mode> <object> <stage>\t<path>`; 120000 is a symbolic link.
          const path = entry.slice(entry.indexOf("\t") + 1);
          if (entry.startsWith("120000 ") || !path.endsWith(`.${config.extension}`)) continue;
          const state = await remoteState(path);
          if (state) out.push(state);
        }
        return out;
      },

      async publish(items) {
        const results: PublishResult[] = [];
        // A renamed document (new slug) leaves its old file behind otherwise. Before anything is
        // written: another document of this run may take the name.
        for (const item of items) {
          if (item.externalId && item.externalId !== item.rendered.key) {
            await git(["rm", "-q", "--sparse", "--ignore-unmatch", "--", item.externalId]);
          }
        }
        for (const item of items) {
          const paths = await writeFiles(item);
          await git(["add", "--sparse", "--", ...paths]);
          results.push({
            documentId: item.documentId,
            externalId: item.rendered.key,
            url: itemUrl(item),
            remoteHash: sha1Blob(utf8(item.rendered.content)),
          });
        }
        const titles = items.map((i) => i.rendered.title);
        const message =
          titles.length === 1
            ? `Publish "${titles[0]}" from Lydie`
            : `Publish ${titles.length} documents from Lydie\n\n${titles.map((t) => `- ${t}`).join("\n")}`;
        const pushed = await commitAndPush(message, branch);
        ctx.log(pushed ? "commit" : "commit-skipped", { files: results.length });
        if (pushed) head = (await git(["rev-parse", "HEAD"])).trim();
        return results;
      },

      async unpublish(items) {
        for (const item of items) {
          await git(["rm", "-q", "--sparse", "--ignore-unmatch", "--", item.externalId]);
        }
        const pushed = await commitAndPush(
          `Unpublish ${items.length} document${items.length === 1 ? "" : "s"} from Lydie`,
          branch,
        );
        ctx.log(pushed ? "commit" : "commit-skipped", { removed: items.length });
      },

      async propose(item, info) {
        const ref = `lydie/${slugify(item.rendered.key.replace(/\.[a-z]+$/, ""))}`;
        await git(["checkout", "-q", "-B", ref]);
        const back = async () => {
          if (head) {
            await git(["checkout", "-q", "-f", branch]);
            await git(["reset", "-q", "--hard", head]);
            return;
          }
          // The branch has no commit yet, so there is nothing to check out: back to it unborn
          // and empty.
          await git(["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
          await git(["read-tree", "--empty"]);
          await git(["clean", "-q", "-f", "-d"]);
        };
        try {
          const paths = await writeFiles(item);
          await git(["add", "--sparse", "--", ...paths]);
          await commitAndPush(`${info.title}\n\n${info.body}`, ref, true);
        } catch (error) {
          // The proposal's failure is the one to report, not a failed way back.
          await back().catch(() => {});
          throw error;
        }
        await back();
        if (!ctx.settings.repository) return { url: ref, ref };
        const [owner] = ctx.settings.repository.split("/");
        const open = await githubApi<Array<{ html_url: string }>>(
          ctx,
          "GET",
          `/repos/${ctx.settings.repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${ref}`)}`,
        );
        if (open[0]) return { url: open[0].html_url, ref };
        const created = await githubApi<{ html_url: string }>(
          ctx,
          "POST",
          `/repos/${ctx.settings.repository}/pulls`,
          { title: info.title, head: ref, base: branch, body: info.body },
        );
        return { url: created.html_url, ref };
      },

      async close() {
        await rm(dir, { recursive: true, force: true });
      },
    };
  },
};
