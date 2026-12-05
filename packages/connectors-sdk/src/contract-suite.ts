import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type {
  AnyConnector,
  ConnectorContext,
  Credentials,
  RenderHelpers,
  Session,
  SourceDocument,
} from "./types";
import { ConnectorError } from "./types";

// The contract every connector meets, run against a fake of its destination. A new connector adds
// one test file that calls `connectorContract` with a harness and the host's context factory.

// Makes the context a connector runs with, as the host would (its guarded fetch, its settings).
export type ContextFactory = (options: {
  connector: AnyConnector;
  settings: Record<string, unknown>;
  credentials: Credentials;
  host?: ConnectorContext["host"];
}) => ConnectorContext;

export type Harness = {
  connector: AnyConnector;
  settings: Record<string, unknown>;
  credentials: Credentials;
  badCredentials: Credentials;
  config: Record<string, unknown>;
  host?: { githubApiUrl?: string };
  // Changes the published item at the destination, as a person would.
  remoteEdit?(externalId: string): Promise<void>;
  // Whether the destination still shows the item publicly after unpublish.
  isLive(externalId: string): Promise<boolean>;
  stop(): Promise<void>;
};

export const sampleDoc = (overrides: Partial<SourceDocument> = {}): SourceDocument => ({
  id: "01JCONTRACT0000000000000001",
  title: "Hello, contract",
  markdown:
    "# Intro\n\nSome **bold** text with a [[Other Note|link]] and [[Missing]].\n\n> [!tip] Remember\n> Tests matter.\n\n- one\n- two\n\n$e = mc^2$\n",
  properties: { tags: ["a", "b"], description: "A test document", slug: "hello-contract" },
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-02T10:00:00.000Z",
  path: [],
  parentSlugs: [],
  ...overrides,
});

export const helpers: RenderHelpers = {
  resolveLink: (target) => (target === "Other Note" ? "/blog/other-note/" : null),
  assetUrl: () => null,
  assetId: () => null,
};

export function connectorContract(
  name: string,
  setup: () => Promise<Harness>,
  { context }: { context: ContextFactory },
) {
  describe(`connector contract: ${name}`, () => {
    let h: Harness;
    let session: Session;
    const ctx = (credentials?: Credentials) =>
      context({
        connector: h.connector,
        settings: h.connector.settingsSchema.parse(h.settings) as Record<string, unknown>,
        credentials: credentials ?? h.credentials,
        ...(h.host ? { host: h.host } : {}),
      });
    const config = () => h.connector.configSchema.parse(h.config) as Record<string, unknown>;

    beforeAll(async () => {
      h = await setup();
      session = await h.connector.open(ctx(), config());
    });
    afterAll(async () => {
      await session?.close();
      await h?.stop();
    });

    test("declares a consistent manifest", () => {
      const c = h.connector;
      expect(c.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(c.auth.length).toBeGreaterThan(0);
      expect(c.configSchema.safeParse({}).success).toBe(true);
      if (c.capabilities.pull) expect(typeof c.toSource).toBe("function");
      if (c.capabilities.assets === "files") expect(typeof c.assetTarget).toBe("function");
      if (c.capabilities.assets === "upload") expect(typeof session.uploadAsset).toBe("function");
      if (c.capabilities.remoteState) expect(typeof session.fetchRemote).toBe("function");
      if (c.capabilities.conflicts === "pullRequest")
        expect(typeof session.propose).toBe("function");
      expect(c.rateLimit.capacity).toBeGreaterThan(0);
    });

    test("validates good credentials and rejects bad ones", async () => {
      const ok = await h.connector.validate(ctx());
      expect(ok).toHaveProperty("account");
      const bad = await h.connector.validate(ctx(h.badCredentials)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(bad).toBeInstanceOf(ConnectorError);
      expect(["auth", "forbidden", "not_found"]).toContain((bad as ConnectorError).kind);
    });

    test("renders deterministically", () => {
      const a = h.connector.render(sampleDoc(), config(), helpers);
      const b = h.connector.render(sampleDoc(), config(), helpers);
      expect(a.content).toBe(b.content);
      expect(h.connector.hash(a)).toBe(h.connector.hash(b));
      // Unpublished link targets become plain text (JSON events carry the source as is).
      if (h.connector.capabilities.format !== "json")
        expect(a.content).not.toContain("[[Missing]]");
      const changed = h.connector.render(sampleDoc({ markdown: "Changed\n" }), config(), helpers);
      expect(h.connector.hash(changed)).not.toBe(h.connector.hash(a));
    });

    let externalId = "";

    test("publishes, then updates in place", async () => {
      const rendered = h.connector.render(sampleDoc(), config(), helpers);
      const [first] = await session.publish([
        { documentId: sampleDoc().id, externalId: null, rendered, files: [] },
      ]);
      expect(first!.externalId).toBeTruthy();
      externalId = first!.externalId;
      if (session.fetchRemote) {
        const remote = await session.fetchRemote({ documentId: sampleDoc().id, externalId });
        expect(remote?.hash).toBe(h.connector.hash(rendered));
        expect(first!.remoteHash).toBe(remote!.hash);
      }
      const edited = h.connector.render(
        sampleDoc({ markdown: "# Intro\n\nEdited body.\n" }),
        config(),
        helpers,
      );
      const [second] = await session.publish([
        { documentId: sampleDoc().id, externalId, rendered: edited, files: [] },
      ]);
      expect(second!.externalId).toBe(externalId);
      if (session.fetchRemote) {
        const remote = await session.fetchRemote({ documentId: sampleDoc().id, externalId });
        expect(remote?.hash).toBe(h.connector.hash(edited));
      }
    });

    test("finds what a create left behind (crash recovery)", async () => {
      if (!session.findExisting) return;
      const edited = h.connector.render(
        sampleDoc({ markdown: "# Intro\n\nEdited body.\n" }),
        config(),
        helpers,
      );
      const found = await session.findExisting({
        documentId: sampleDoc().id,
        externalId: null,
        rendered: edited,
        files: [],
      });
      expect(found?.externalId).toBe(externalId);
      expect(found?.hash).toBe(h.connector.hash(edited));
    });

    test("detects an edit made at the destination", async () => {
      if (!session.fetchRemote || !h.remoteEdit) return;
      const before = await session.fetchRemote({ documentId: sampleDoc().id, externalId });
      await h.remoteEdit(externalId);
      // A fresh session sees the destination as it is now.
      const fresh = await h.connector.open(ctx(), config());
      try {
        const after = await fresh.fetchRemote!({ documentId: sampleDoc().id, externalId });
        expect(after?.hash).not.toBe(before?.hash);
        expect(after?.content).not.toBe(before?.content);
      } finally {
        await fresh.close();
      }
    });

    test("maps rendered output back to the source (pull)", () => {
      if (!h.connector.toSource) return;
      const doc = sampleDoc();
      const rendered = h.connector.render(doc, config(), helpers);
      const back = h.connector.toSource(rendered.content, rendered.rewrites, config());
      // Links and callouts come back as written; only website-only removals may differ.
      expect(back.markdown.trim()).toBe(doc.markdown.trim());
    });

    test("unpublishes", async () => {
      const fresh = await h.connector.open(ctx(), config());
      try {
        await fresh.unpublish([{ documentId: sampleDoc().id, externalId }]);
      } finally {
        await fresh.close();
      }
      expect(await h.isLive(externalId)).toBe(false);
    });
  });
}
