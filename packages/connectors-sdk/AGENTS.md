# AGENTS.md - @lydie/connectors-sdk

What a publishing connector implements and the pure helpers connectors share: the `Connector`
interface, the render kit (Lydie Markdown → Markdown for static sites as small splices of the
source, and back; → safe HTML for CMSs), and the contract suite every connector runs against a fake
of its destination. A host (the publishing engine) owns everything around a connector: credentials,
the queue, retries, idempotency, remote-change detection, conflicts and the run log.

Licence: MIT.

## May depend on

`@lydie/contract`, `@lydie/markdown`. `scripts/check-boundaries.ts` is authoritative and runs
in CI. External: `yaml`, `zod` (schemas in the manifest), `prosemirror-model` (types).

## Rules

- No host in here: nothing reads credentials, the network or the filesystem. A connector gets all
  of that from its `ConnectorContext`, and must use `ctx.fetch` for every request.
- Everything in the main entry is pure and deterministic: the same document renders to the same
  bytes and hash.
- The safe Markdown → HTML that share pages and connectors both use is `@lydie/markdown`'s
  (`renderMarkdown`), re-exported here by `html.ts`.
- `bun:test` is imported only by `src/contract-suite.ts` (the `./contract-suite` subpath), never by
  the main entry.

## Public API

`src/index.ts`:

```ts
// types.ts
Connector<Settings, Config>, AnyConnector, ConnectorContext, Session, AuthMethod, Capabilities,
RateLimitPolicy, SourceDocument, AssetRef, RenderHelpers, Rendered, RemoteState, PublishItem,
PublishResult, ProposeResult, ValidationResult, Credentials, ErrorKind
ConnectorError                                   // kind, retryable, retryAfterMs, status
httpError(response, what): Promise<ConnectorError>   // 429 and 5xx retryable
parseRetryAfter(value): number | undefined

// render-kit.ts
slugify, frontmatter, splitFrontmatter
prop, stringProp, listProp, boolProp             // document properties by any of several names
attachmentIdIn, looksLikeFile, assetRefs         // attachments in a body
toSiteMarkdown(source, options): { text, rewrites }   // links, embeds, callouts, columns, table widths
fromSiteMarkdown(text, rewrites): string          // undoes the rewrites that are still intact
toHtml(markdown, options): string

// html.ts: from @lydie/markdown
renderMarkdown(markdown, options?), escapeHtml(text), safeUrl(url, image?)

// content-disposition.ts
contentDisposition(type, filename): string       // RFC 6266/8187: ASCII filename + filename*
```

The built-in connectors are `@lydie/connectors`.

`src/contract-suite.ts` (`@lydie/connectors-sdk/contract-suite`):

```ts
connectorContract(name, setup: () => Promise<Harness>, { context: ContextFactory })
sampleDoc(overrides?), helpers                   // a document and render helpers for tests
```

The host passes `context`, which makes the `ConnectorContext` a connector runs with (its guarded
fetch and configuration), so the suite tests a connector the way that host runs it.

## Tests

```bash
bun --filter=@lydie/connectors-sdk run test
```
