# AGENTS.md - @lydie/connectors

The built-in publishing connectors, one file each, implementing `Connector` from
`@lydie/connectors-sdk`: GitHub (any git remote: commits, branches and pull requests),
WordPress (REST API with an Application Password; `wordpress-blocks.ts` reads block markup as Lydie
Markdown and keeps unchanged blocks on update) and a signed webhook. A host (the publishing engine)
runs them; `@lydie/connectors/fakes` are stand-ins for their destinations, for tests here and in
hosts.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/connectors-sdk`, `@lydie/markdown`, `@lydie/editor` (`@lydie/editor/schema` only).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI. External: `zod`, `yaml`,
`prosemirror-model`, `happy-dom` (parsing WordPress HTML).

## Rules

- Connectors run under Node as well as Bun (the desktop app's main process is Node): no `Bun.*` in
  connector code. Git runs through `node:child_process`. The fakes are test code and may use Bun
  (`Bun.serve`, `Bun.spawn`).
- A connector reaches the network only through `ctx.fetch`, and checks any other URL it connects to
  (git remotes) with `ctx.assertUrl`. It reads credentials only from `ctx.credentials`.
- A new connector: one file, add it to `connectors` in `src/index.ts`, a fake of its destination in
  `src/fakes/`, and a test file calling `connectorContract`
  (`@lydie/connectors-sdk/contract-suite`) with that fake and `testContext`.

## Public API

`src/index.ts`:

```ts
connectors: Readonly<Record<string, AnyConnector>>   // by id
getConnector(id): AnyConnector | undefined
githubConnector, wordpressConnector, webhookConnector
signWebhook(secret, id, timestamp, body), verifyWebhook(secret, headers, body, now?)
```

`src/fakes/index.ts` (`@lydie/connectors/fakes`, Bun only):

```ts
createFakeGitHub({ branch?, seed? }?): Promise<FakeGitHub>   // bare git remote, REST API, OAuth
createFakeWordPress({ port? }?): Promise<FakeWordPress>     // wp/v2 posts, pages, media
createWebhookReceiver(): Promise<WebhookReceiver>           // verifies deliveries, can fail on purpose
```

## Tests

```bash
bun --filter=@lydie/connectors run test
```

The tests run connectors with `src/test-context.ts`: plain `fetch`, local remotes allowed, no rate
limit, the log collected. A host's own fetch guard, throttling and request log are tested by that
host.
