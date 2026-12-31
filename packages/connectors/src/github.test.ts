import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectorContract, helpers, sampleDoc } from "@lydie/connectors-sdk/contract-suite";

import { createFakeGitHub, type FakeGitHub } from "./fakes/github";
import { githubConnector, windowsEnv } from "./github";
import { testContext } from "./test-context";

connectorContract(
  "github",
  async () => {
    const fake = await createFakeGitHub();
    return {
      connector: githubConnector as never,
      settings: { repository: fake.repository, remoteUrl: fake.remoteUrl },
      credentials: { token: fake.token },
      badCredentials: { token: "ghp_wrongwrongwrong" },
      config: { preset: "astro" },
      host: { githubApiUrl: fake.apiUrl },
      async remoteEdit(path) {
        const current = (await fake.read(path)) ?? "";
        await fake.edit(
          path,
          current.replace("Edited body.", "Edited body, then fixed on GitHub."),
        );
      },
      isLive: async (path) => (await fake.read(path)) !== null,
      stop: () => fake.stop(),
    };
  },
  { context: testContext },
);

describe("github connector", () => {
  let fake: FakeGitHub;
  beforeEach(async () => {
    fake = await createFakeGitHub();
  });
  afterEach(() => fake.stop());

  const ctx = () =>
    testContext({
      connector: githubConnector as never,
      settings: githubConnector.settingsSchema.parse({
        repository: fake.repository,
        remoteUrl: fake.remoteUrl,
      }),
      credentials: { token: fake.token },
      host: { githubApiUrl: fake.apiUrl },
    }) as Parameters<typeof githubConnector.open>[0];

  test("presets put files, frontmatter and links where each generator expects them", () => {
    const doc = sampleDoc({ properties: { tags: ["x"], date: "2026-03-04", slug: "hello" } });
    const astro = githubConnector.render(
      doc,
      githubConnector.configSchema.parse({ preset: "astro" }),
      helpers,
    );
    expect(astro.key).toBe("src/content/blog/hello.md");
    expect(astro.content).toStartWith("---\ntitle: Hello, contract\n");
    expect(astro.content).toContain("pubDate: 2026-03-04T00:00:00.000Z");
    expect(astro.content).toContain("[link](/blog/other-note/)");
    expect(astro.content).toContain("> [!tip] Remember");

    const jekyll = githubConnector.render(
      doc,
      githubConnector.configSchema.parse({ preset: "jekyll" }),
      helpers,
    );
    expect(jekyll.key).toBe("_posts/2026-03-04-hello.md");
    expect(jekyll.content).toContain("layout: post");

    const hugo = githubConnector.render(
      doc,
      githubConnector.configSchema.parse({ preset: "hugo" }),
      helpers,
    );
    expect(hugo.key).toBe("content/posts/hello.md");
    expect(hugo.content).toContain("lastmod:");

    const docusaurus = githubConnector.render(
      doc,
      githubConnector.configSchema.parse({ preset: "docusaurus" }),
      helpers,
    );
    expect(docusaurus.key).toBe("docs/hello.md");
    expect(docusaurus.content).toContain(":::tip[Remember]\nTests matter.\n:::");
    // Admonitions map back for pulls.
    const back = githubConnector.toSource!(docusaurus.content, docusaurus.rewrites, {} as never);
    expect(back.markdown).toContain("> [!tip] Remember\n> Tests matter.");
  });

  test("a Docusaurus pull keeps links inside an admonition, and their other copies", () => {
    const markdown = "See [[Other Note]].\n\n> [!tip] Remember\n> Read [[Other Note]] first.\n";
    const config = githubConnector.configSchema.parse({ preset: "docusaurus" });
    const rendered = githubConnector.render(sampleDoc({ markdown }), config, helpers);
    expect(rendered.content).toContain(
      ":::tip[Remember]\nRead [Other Note](/blog/other-note/) first.\n:::",
    );
    const back = githubConnector.toSource!(rendered.content, rendered.rewrites, config);
    expect(back.markdown).toBe(markdown);
  });

  test("a Docusaurus file keeps callout syntax in code blocks, and a pull too", () => {
    const markdown =
      "```md\n> [!tip] Remember\n> Read [[Other Note]] first. %%c%%\n```\n\n> [!tip] Remember\n> Tests matter.\n";
    const config = githubConnector.configSchema.parse({ preset: "docusaurus" });
    const rendered = githubConnector.render(sampleDoc({ markdown }), config, helpers);
    expect(rendered.content).toContain(
      "```md\n> [!tip] Remember\n> Read [[Other Note]] first. %%c%%\n```\n\n:::tip[Remember]\nTests matter.\n:::",
    );
    const back = githubConnector.toSource!(rendered.content, rendered.rewrites, config);
    expect(back.markdown).toBe(markdown);
  });

  test("one commit per run, nothing when nothing changed, a pull request on conflict", async () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const a = githubConnector.render(
      sampleDoc({ id: "A", title: "A", properties: {} }),
      config,
      helpers,
    );
    const b = githubConnector.render(
      sampleDoc({ id: "B", title: "B", properties: {} }),
      config,
      helpers,
    );
    let session = await githubConnector.open(ctx(), config);
    await session.publish([
      {
        documentId: "A",
        externalId: null,
        rendered: a,
        files: [{ path: "docs/assets/x.png", bytes: new Uint8Array([1, 2, 3]) }],
      },
      { documentId: "B", externalId: null, rendered: b, files: [] },
    ]);
    await session.close();
    expect(await fake.commitCount()).toBe(1);
    expect(await fake.read("docs/a.md")).toBe(a.content);

    session = await githubConnector.open(ctx(), config);
    await session.publish([{ documentId: "A", externalId: "docs/a.md", rendered: a, files: [] }]);
    expect(await fake.commitCount()).toBe(1);

    const a2 = githubConnector.render(
      sampleDoc({ id: "A", title: "A", properties: {}, markdown: "Changed in Lydie.\n" }),
      config,
      helpers,
    );
    const proposal = await session.propose!(
      { documentId: "A", externalId: "docs/a.md", rendered: a2, files: [] },
      { title: "Update A", body: "conflict" },
    );
    await session.close();
    expect(proposal.url).toBe(`https://github.com/${fake.repository}/pull/1`);
    expect(await fake.branches()).toContain(proposal.ref);
    expect(await fake.read("docs/a.md")).toBe(a.content);
    expect(await fake.read("docs/a.md", proposal.ref)).toBe(a2.content);
    expect(fake.pulls[0]).toMatchObject({ head: proposal.ref, base: "main" });
  });

  test("a proposal to a repository with no commits leaves the session's branch as it was", async () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const a = githubConnector.render(
      sampleDoc({ id: "A", title: "A", properties: {} }),
      config,
      helpers,
    );
    const b = githubConnector.render(
      sampleDoc({ id: "B", title: "B", properties: {} }),
      config,
      helpers,
    );
    const session = await githubConnector.open(ctx(), config);
    const proposal = await session.propose!(
      { documentId: "A", externalId: null, rendered: a, files: [] },
      { title: "Add A", body: "first" },
    );
    expect(await fake.read("docs/a.md", proposal.ref)).toBe(a.content);
    await session.publish([{ documentId: "B", externalId: null, rendered: b, files: [] }]);
    await session.close();
    expect(await fake.read("docs/b.md")).toBe(b.content);
    expect(await fake.read("docs/a.md")).toBeNull();
  });

  test("a proposal that fails reports its own error and leaves the session on its branch", async () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const a = githubConnector.render(
      sampleDoc({ id: "A", title: "A", properties: {} }),
      config,
      helpers,
    );
    const session = await githubConnector.open(ctx(), config);
    await session.publish([{ documentId: "A", externalId: null, rendered: a, files: [] }]);
    const commits = await fake.commitCount();

    await expect(
      session.propose!(
        {
          documentId: "A",
          externalId: "docs/a.md",
          rendered: { ...a, content: "Changed.\n" },
          files: [{ path: "../outside.png", bytes: new Uint8Array([1]) }],
        },
        { title: "Update A", body: "conflict" },
      ),
    ).rejects.toThrow("Refusing to write ../outside.png");

    const b = githubConnector.render(
      sampleDoc({ id: "B", title: "B", properties: {} }),
      config,
      helpers,
    );
    await session.publish([{ documentId: "B", externalId: null, rendered: b, files: [] }]);
    await session.close();
    expect(await fake.commitCount()).toBe(commits + 1);
    expect(await fake.read("docs/a.md")).toBe(a.content);
    expect(await fake.read("docs/b.md")).toBe(b.content);
  });

  test("as a source: lists the content folder's files and turns each into a document that renders back to its path", async () => {
    await fake.edit(
      "docs/hand-written.md",
      "---\ntitle: Written on GitHub\ntags: [a, b]\nnested: { not: kept }\n---\nBody with a [link](/docs/a.md).\n",
    );
    await fake.edit("docs/no-frontmatter.md", "Just text.\n");
    await fake.edit("docs/deeper/skipped.md", "Not in the folder itself.\n");
    await fake.edit("docs/notes.txt", "Not Markdown.\n");
    const config = githubConnector.configSchema.parse({ preset: "plain", root: "folder" });
    expect(githubConnector.rootIsContainer!(config)).toBe(true);
    const session = await githubConnector.open(ctx(), config);
    const remotes = await session.listRemote!();
    await session.close();
    const paths = remotes.map((r) => r.externalId);
    expect(paths).toContain("docs/hand-written.md");
    expect(paths).toContain("docs/no-frontmatter.md");
    expect(paths).not.toContain("docs/deeper/skipped.md");
    expect(paths).not.toContain("docs/notes.txt");

    const written = githubConnector.toDocument!(
      remotes.find((r) => r.externalId === "docs/hand-written.md")!,
      config,
    );
    expect(written).toMatchObject({
      title: "Written on GitHub",
      markdown: "Body with a [link](/docs/a.md).\n",
      // The file keeps its name, whatever the title says.
      properties: { tags: ["a", "b"], slug: "hand-written" },
    });
    const plain = githubConnector.toDocument!(
      remotes.find((r) => r.externalId === "docs/no-frontmatter.md")!,
      config,
    );
    expect(plain).toEqual({
      title: "no-frontmatter",
      markdown: "Just text.\n",
      properties: {},
      folders: [],
    });
    // Nested: a file's directories under the content folder are its folders.
    const nested = githubConnector.configSchema.parse({ preset: "plain", nested: true });
    expect(
      githubConnector.toDocument!(
        { externalId: "docs/guides/Deep_Dive/details.md", url: null, hash: "", content: "x\n" },
        nested,
      ).folders,
    ).toEqual([
      { title: "guides", externalId: "docs/guides/", properties: {} },
      {
        title: "Deep_Dive",
        externalId: "docs/guides/Deep_Dive/",
        properties: { slug: "Deep_Dive" },
      },
    ]);
    // A file that opens with a heading is called that; the heading stays in the body.
    expect(
      githubConnector.toDocument!(
        {
          externalId: "docs/handbook.md",
          url: null,
          hash: "",
          content: "# The Handbook\n\nText.\n",
        },
        config,
      ),
    ).toEqual({
      title: "The Handbook",
      markdown: "# The Handbook\n\nText.\n",
      properties: { slug: "handbook" },
      folders: [],
    });
    for (const [doc, path] of [
      [written, "docs/hand-written.md"],
      [plain, "docs/no-frontmatter.md"],
    ] as const) {
      const again = githubConnector.render(
        sampleDoc({ title: doc.title, properties: doc.properties, markdown: doc.markdown }),
        config,
        helpers,
      );
      expect(again.key).toBe(path);
    }

    const jekyll = githubConnector.configSchema.parse({ preset: "jekyll" });
    const post = githubConnector.toDocument!(
      { externalId: "_posts/2026-03-04-hello-there.md", url: null, hash: "", content: "Hi.\n" },
      jekyll,
    );
    expect(post).toMatchObject({ title: "hello-there", properties: { date: "2026-03-04" } });
  });

  test("an update keeps the file's frontmatter as written and changes only what the document changed", () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const update = (
      base: string,
      change: (doc: ReturnType<typeof sampleDoc>) => ReturnType<typeof sampleDoc>,
    ) => {
      const then = githubConnector.toDocument!(
        { externalId: "docs/note.md", url: null, hash: "", content: base },
        config,
      );
      const doc = change(
        sampleDoc({ title: then.title, properties: then.properties, markdown: then.markdown }),
      );
      const render = (d: typeof doc) => githubConnector.render(d, config, helpers);
      return githubConnector.rebase!({ rendered: render(doc), doc, base, config, render }).content;
    };
    const written = "---\n# kept\ntitle: A note\ntags: [a, b]\nnested: {stays: true}\n---\nBody.\n";

    // Nothing changed: the same bytes (so a pulled edit is never written back).
    expect(update(written, (d) => d)).toBe(written);
    // A body edit touches no frontmatter: no date added, no list restyled, the comment stays.
    expect(update(written, (d) => ({ ...d, markdown: "Body, edited.\n" }))).toBe(
      written.replace("Body.", "Body, edited."),
    );
    // A property set, changed and removed in Lydie: only those keys.
    expect(update(written, (d) => ({ ...d, properties: { status: "done" } }))).toBe(
      "---\n# kept\ntitle: A note\nnested: {stays: true}\nstatus: done\n---\nBody.\n",
    );
    expect(
      update(written, (d) => ({
        ...d,
        title: "Renamed",
        properties: { ...d.properties, slug: "note" },
      })),
    ).toContain("title: Renamed\ntags: [a, b]");
    // A file without frontmatter stays without, until a property is set.
    const bare = "# Handbook\n\nText.";
    expect(update(bare, (d) => ({ ...d, markdown: "# Handbook\n\nText, edited.\n" }))).toBe(
      "# Handbook\n\nText, edited.\n",
    );
    expect(update(bare, (d) => d)).toBe(bare);
    expect(update(bare, (d) => ({ ...d, properties: { ...d.properties, status: "done" } }))).toBe(
      "---\nstatus: done\n---\n\n# Handbook\n\nText.",
    );
  });

  test("a branch that git would read as an option is refused", () => {
    const branch = (name: string) =>
      githubConnector.settingsSchema.safeParse({ repository: "ada/notes", branch: name }).success;
    expect(["-f", "--orphan=x", "--orphan"].filter(branch)).toEqual([]);
    expect(["main", "docs/new-site", "v1.2"].filter((name) => !branch(name))).toEqual([]);
  });

  test("git on Windows gets what a process there needs, and none of the app's secrets", () => {
    const from = {
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      SECRET: "x",
    };
    const { SECRET: _, ...needed } = from;
    expect(windowsEnv(from, "win32")).toEqual(needed);
    expect(windowsEnv(from, "linux")).toEqual({});
  });

  test("commit author and message prefix come from the connection's settings", async () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const author = async (settings: Record<string, unknown>, id: string) => {
      const context = {
        ...ctx(),
        settings: githubConnector.settingsSchema.parse({
          repository: fake.repository,
          remoteUrl: fake.remoteUrl,
          ...settings,
        }),
        author: { name: "Ada Publisher", email: "ada@example.com" },
      };
      const session = await githubConnector.open(context, config);
      const rendered = githubConnector.render(
        sampleDoc({ id, title: id, properties: {} }),
        config,
        helpers,
      );
      await session.publish([{ documentId: id, externalId: null, rendered, files: [] }]);
      await session.close();
      const proc = Bun.spawn(
        [
          "git",
          "--git-dir",
          fake.remoteUrl.replace("file://", ""),
          "log",
          "-1",
          "--format=%an <%ae> | %cn | %s",
          "main",
        ],
        { stdout: "pipe" },
      );
      return (await new Response(proc.stdout).text()).trim();
    };
    expect(await author({}, "By publisher")).toBe(
      'Ada Publisher <ada@example.com> | Lydie | Publish "By publisher" from Lydie',
    );
    expect(await author({ commitAuthor: "lydie", commitPrefix: "docs:" }, "By Lydie")).toBe(
      'Lydie <publish@lydie.co> | Lydie | docs: Publish "By Lydie" from Lydie',
    );
    expect(
      await author(
        { commitAuthor: "custom", authorName: "Docs Bot", authorEmail: "docs@example.com" },
        "By bot",
      ),
    ).toBe('Docs Bot <docs@example.com> | Lydie | Publish "By bot" from Lydie');
    const missing = {
      ...ctx(),
      settings: githubConnector.settingsSchema.parse({
        repository: fake.repository,
        remoteUrl: fake.remoteUrl,
        commitAuthor: "custom",
      }),
    };
    const error = await githubConnector.validate(missing).catch((e: Error) => e);
    expect((error as Error).message).toContain("author name and email");
  });

  test("a link in the repository to a file outside it is not read, listed or written through", async () => {
    const outside = await mkdtemp(join(tmpdir(), "lydie-outside-"));
    try {
      await writeFile(join(outside, "secret.md"), "a secret of this machine");
      await fake.edit("docs/page.md", "A page.\n");
      await fake.link("docs/linked.md", join(outside, "secret.md"));
      await fake.link("docs/folder", outside);
      const config = githubConnector.configSchema.parse({ preset: "plain", nested: true });
      const session = await githubConnector.open(ctx(), config);
      const listed = await session.listRemote!();
      expect(listed.map((state) => state.externalId)).toEqual(["docs/page.md"]);
      for (const externalId of ["docs/linked.md", "docs/folder/secret.md"]) {
        const state = await session.fetchRemote!({ documentId: "A", externalId });
        expect(state?.content ?? "").not.toContain("a secret");
      }
      const rendered = githubConnector.render(
        sampleDoc({ title: "linked", properties: {} }),
        config,
        helpers,
      );
      await session.publish([{ documentId: "A", externalId: null, rendered, files: [] }]);
      await session.close();
      expect(await readFile(join(outside, "secret.md"), "utf8")).toBe("a secret of this machine");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("pages that take each other's names in one run all stay", async () => {
    const config = githubConnector.configSchema.parse({ preset: "plain" });
    const item = (id: string, slug: string, externalId: string | null) => ({
      documentId: id,
      externalId,
      rendered: githubConnector.render(
        sampleDoc({ id, title: id, markdown: `Text of ${id}\n`, properties: { slug } }),
        config,
        helpers,
      ),
      files: [],
    });
    let session = await githubConnector.open(ctx(), config);
    await session.publish([item("one", "a", null), item("two", "b", null)]);
    await session.close();
    session = await githubConnector.open(ctx(), config);
    await session.publish([item("one", "b", "docs/a.md"), item("two", "c", "docs/b.md")]);
    await session.close();
    expect(await fake.read("docs/a.md")).toBeNull();
    expect(await fake.read("docs/b.md")).toContain("Text of one");
    expect(await fake.read("docs/c.md")).toContain("Text of two");
  });

  test("refuses non-https remotes when local remotes are not allowed", async () => {
    const strict = { ...ctx(), allowLocal: false };
    const error = await githubConnector.validate(strict).catch((e: Error) => e);
    expect((error as Error).message).toContain("https");
  });
});
