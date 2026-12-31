import type { z } from "zod";

// The connector SDK: what one destination implements, in one file. It depends on no host, so a
// connector runs wherever a host provides its context: Lydie's hosted publishing, or local mode
// with the user's own keys.
//
// The host (the publishing engine) owns everything around a connector: credentials, the queue,
// retries, idempotency, remote-change detection and conflicts, the run log and assets. A
// connector renders a document for its destination and moves bytes.

export type Credentials = Record<string, string>;

export type AuthMethod =
  // API keys, application passwords, personal access tokens. `fields` is what people type in.
  | {
      type: "token";
      label: string;
      fields: z.ZodType<Credentials>;
      // The field whose last four characters identify the credential in lists.
      hintField?: string;
    }
  // OAuth 2.0 authorization code flow (with PKCE when supported). The host keeps the client id
  // and secret; the credentials are { accessToken, refreshToken?, expiresAt? }.
  | {
      type: "oauth2";
      label: string;
      authorizePath: string;
      tokenPath: string;
      scopes: readonly string[];
      pkce: boolean;
    }
  // The host makes the secret (webhook signing keys) and shows it once.
  | { type: "generated"; label: string; generate(): Credentials; reveal: readonly string[] };

export type Capabilities = {
  // What render() produces: files in a repository, HTML for a CMS, or a JSON event.
  format: "markdown" | "html" | "json";
  // fetchRemote() reports the destination's current state, so remote edits are detected.
  remoteState: boolean;
  // Remote edits can be brought back into the document (render output maps back to Markdown).
  pull: boolean;
  // When both sides changed: open a pull request with our version, or stop and show a diff.
  conflicts: "pullRequest" | "diverge" | "none";
  // Attachments: committed as files, uploaded to the destination's media library, or linked.
  assets: "files" | "upload" | "link";
  // What unpublish does at the destination.
  unpublish: "delete" | "draft" | "notify";
  // Native drafts and scheduling at the destination.
  drafts: boolean;
  schedule: boolean;
};

export type RateLimitPolicy = { capacity: number; refillPerMinute: number };

// A Lydie document as the engine hands it to render().
export type SourceDocument = {
  id: string;
  title: string;
  // The body, without frontmatter (hosted bodies carry none; properties are separate).
  markdown: string;
  properties: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  // Titles from the publication's root down to the parent (empty for the root).
  path: readonly string[];
  // The ancestor documents' slugs, for nested paths.
  parentSlugs: readonly string[];
};

export type AssetRef = {
  attachmentId: string;
  filename: string;
  contentType: string;
  sha256: string;
  size: number;
};

export type RenderHelpers = {
  // URL of another document at this destination, or null (render the link as plain text).
  resolveLink(target: string): string | null;
  // Title of the document an id names, or null (whoever publishes may not read it, or it is gone).
  titleOf?(id: string): string | null;
  // URL of an attachment at this destination, or null if it is not available.
  assetUrl(ref: string): string | null;
  // The destination's id for an uploaded attachment (featured images), if it has one.
  assetId(ref: string): string | null;
};

export type Rendered = {
  // Stable identity at the destination before it assigns one (repository path, slug).
  key: string;
  title: string;
  // What is sent. Opaque to the engine.
  payload: unknown;
  // Diffable text of the payload (the file, the HTML): the three-way diff works on it.
  content: string;
  // [rendered, source] substitutions, so pulled text can be mapped back to Markdown.
  rewrites: Array<[string, string]>;
};

export type ConnectorContext<Settings = Record<string, unknown>> = {
  settings: Settings;
  credentials: Credentials;
  // Guarded fetch: private addresses refused unless allowed, rate-limited per connection, logged
  // as run steps. Connectors must use it for every request.
  fetch: typeof fetch;
  // Allows local remotes (file:// git, loopback) for tests and development.
  allowLocal: boolean;
  // Refuses URLs that point into private networks (for connections made outside `fetch`, e.g. git).
  assertUrl(url: string): Promise<void>;
  // Who to attribute commits to.
  author: { name: string; email: string };
  log(step: string, detail?: Record<string, unknown>): void;
  signal: AbortSignal;
  // OAuth endpoints and other host configuration the connector may need.
  host: { githubApiUrl?: string };
};

export type RemoteState = {
  externalId: string;
  url: string | null;
  // Comparable with hash(rendered): equal means the destination has exactly what we render.
  hash: string;
  // Diffable text, as in Rendered.content.
  content: string;
};

export type PublishItem = {
  documentId: string;
  externalId: string | null;
  rendered: Rendered;
  // Attachments to commit next to it (files mode), with their bytes and target path.
  files: Array<{ path: string; bytes: Uint8Array }>;
};

export type PublishResult = {
  documentId: string;
  externalId: string;
  url: string | null;
  // The destination's hash of what it stored (may differ from hash(rendered) if it normalises).
  remoteHash: string;
};

export type ProposeResult = { url: string; ref: string };

export type Session = {
  fetchRemote?(item: { documentId: string; externalId: string }): Promise<RemoteState | null>;
  // Everything the destination has in this publication's place (the files of a repository
  // folder), whether or not Lydie put it there. With `toDocument`, a publication can start from
  // the destination: the engine creates documents for what it has none for (publication.run
  // with `import`).
  listRemote?(): Promise<RemoteState[]>;
  // After a crash between "create" and recording its id: find what the create left behind.
  findExisting?(item: PublishItem): Promise<RemoteState | null>;
  uploadAsset?(asset: AssetRef & { bytes: Uint8Array }): Promise<{ id: string; url: string }>;
  // Creates or updates. Implementations may batch (one commit for every file).
  publish(items: readonly PublishItem[]): Promise<PublishResult[]>;
  unpublish(items: ReadonlyArray<{ documentId: string; externalId: string }>): Promise<void>;
  // Conflicts: propose our version for review instead of overwriting (a pull request).
  propose?(item: PublishItem, info: { title: string; body: string }): Promise<ProposeResult>;
  close(): Promise<void>;
};

export type ValidationResult = { account: string | null; warnings?: string[] };

export type Connector<
  Settings extends Record<string, unknown> = Record<string, unknown>,
  Config extends Record<string, unknown> = Record<string, unknown>,
> = {
  id: string;
  name: string;
  description: string;
  auth: readonly AuthMethod[];
  // Per connection (repository, site URL). Not secret.
  settingsSchema: z.ZodType<Settings>;
  // Per publication (path preset, post status, field mapping).
  configSchema: z.ZodType<Config>;
  capabilities: Capabilities;
  rateLimit: RateLimitPolicy;
  // Checks the credentials and settings against the destination.
  validate(ctx: ConnectorContext<Settings>): Promise<ValidationResult>;
  // Where an attachment goes when assets are files: repository path and public URL.
  assetTarget?(asset: AssetRef, config: Config): { path: string; url: string };
  // URL a document will have once published, when it can be known in advance (static sites).
  plannedUrl?(doc: SourceDocument, config: Config): string | null;
  render(doc: SourceDocument, config: Config, helpers: RenderHelpers): Rendered;
  // The hash of a rendering, in the scheme fetchRemote() uses.
  hash(rendered: Rendered): string;
  // pull: maps destination content back to a Markdown body (and the properties it carries).
  toSource?(
    content: string,
    rewrites: ReadonlyArray<[string, string]>,
    config: Config,
  ): { markdown: string; properties: Record<string, unknown> | null };
  // import: the document to create for something at the destination that Lydie has no document
  // for. Its properties should make render() give the same key back (a slug), so a later publish
  // updates it in place instead of writing a second copy.
  toDocument?(
    remote: RemoteState,
    config: Config,
  ): {
    title: string;
    markdown: string;
    properties: Record<string, unknown>;
    // The containers it sits in at the destination, from the publication's root down (a file's
    // directories). The engine makes one document for each, once, and never publishes them: they
    // are the folders. Their `externalId` ends with "/".
    folders?: Array<{ title: string; externalId: string; properties: Record<string, unknown> }>;
  };
  // Updating something the destination already has. `base` is its content as of the last sync;
  // `render` renders another state of the document with the same links and assets. Returns what
  // to write so that only what changed in the document changes there (a file keeps the
  // frontmatter it has, as written, apart from the properties that changed). Without it, an
  // update writes the rendering as it is.
  rebase?(input: {
    rendered: Rendered;
    doc: SourceDocument;
    base: string;
    config: Config;
    render(doc: SourceDocument): Rendered;
  }): Rendered;
  // true: the publication's root document stands for the place itself (a repository folder, a
  // blog) and is not published; its subpages are. This is what makes a publication a connected
  // folder (plan §7).
  rootIsContainer?(config: Config): boolean;
  // `run`: what this session publishes for. A retry of it opens with the same `id`, another run never does.
  open(ctx: ConnectorContext<Settings>, config: Config, run?: { id: string }): Promise<Session>;
};

export type AnyConnector = Connector<Record<string, unknown>, Record<string, unknown>>;

export type ErrorKind =
  | "auth"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "conflict"
  | "invalid"
  | "network"
  | "remote";

// Thrown by connectors. `retryable` errors are retried with backoff (honouring retryAfterMs);
// others fail the item at once.
export class ConnectorError extends Error {
  readonly kind: ErrorKind;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;
  readonly status: number | undefined;

  constructor(
    kind: ErrorKind,
    message: string,
    options: { retryable?: boolean; retryAfterMs?: number; status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ConnectorError";
    this.kind = kind;
    this.retryable = options.retryable ?? (kind === "network" || kind === "rate_limited");
    this.retryAfterMs = options.retryAfterMs;
    this.status = options.status;
  }
}

// Maps an HTTP error response to a ConnectorError (429 and 5xx are retryable).
export async function httpError(response: Response, what: string): Promise<ConnectorError> {
  const text = await response.text().catch(() => "");
  const snippet = text.slice(0, 300);
  const status = response.status;
  const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
  const message = `${what}: HTTP ${status}${snippet ? ` ${snippet}` : ""}`;
  if (status === 401) return new ConnectorError("auth", message, { status });
  if (status === 403) return new ConnectorError("forbidden", message, { status });
  if (status === 404 || status === 410) return new ConnectorError("not_found", message, { status });
  if (status === 409) return new ConnectorError("conflict", message, { status });
  if (status === 429) {
    return new ConnectorError("rate_limited", message, {
      status,
      ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
    });
  }
  if (status >= 500 || status === 408) {
    return new ConnectorError("remote", message, {
      status,
      retryable: true,
      ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
    });
  }
  return new ConnectorError("invalid", message, { status });
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
