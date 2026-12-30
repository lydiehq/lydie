import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// A local stand-in for GitHub: a real bare git repository (the connector pushes to it over
// file://, so every git operation is real), plus the REST endpoints the connector calls and the
// OAuth token endpoint. Response shapes follow the GitHub REST docs (2022-11-28):
// GET /user, GET /repos/{owner}/{repo}, GET and POST /repos/{owner}/{repo}/pulls, and
// POST /login/oauth/access_token (application/json answer, errors as 200 with `error`).

export type FakeGitHub = {
  apiUrl: string;
  remoteUrl: string;
  repository: string;
  token: string;
  pulls: Array<{
    number: number;
    title: string;
    head: string;
    base: string;
    body: string;
    html_url: string;
  }>;
  requests: Array<{ method: string; path: string }>;
  // OAuth: what the provider would do after the person approves.
  approve(codeChallenge: string): string;
  oauth: { clientId: string; clientSecret: string };
  // Repository inspection and remote edits (a person committing on GitHub).
  read(path: string, ref?: string): Promise<string | null>;
  commitCount(ref?: string): Promise<number>;
  branches(): Promise<string[]>;
  edit(path: string, content: string | null, message?: string): Promise<void>;
  // Commits a symbolic link.
  link(path: string, target: string): Promise<void>;
  stop(): Promise<void>;
};

async function git(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Remote Person",
      GIT_AUTHOR_EMAIL: "person@example.com",
      GIT_COMMITTER_NAME: "Remote Person",
      GIT_COMMITTER_EMAIL: "person@example.com",
    },
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);
  return out;
}

export async function createFakeGitHub(
  options: { branch?: string; seed?: Record<string, string> } = {},
): Promise<FakeGitHub> {
  const branch = options.branch ?? "main";
  const root = await mkdtemp(join(tmpdir(), "lydie-fake-github-"));
  const bare = join(root, "repo.git");
  await mkdir(bare);
  await git(bare, ["init", "-q", "--bare", "-b", branch]);
  const token = `ghp_${randomBytes(12).toString("hex")}`;
  const owner = "octo";
  const repository = `${owner}/site`;
  const oauth = { clientId: "Iv1.fakeclient", clientSecret: "fake-secret" };
  const codes = new Map<string, string>();
  const pulls: FakeGitHub["pulls"] = [];
  const requests: FakeGitHub["requests"] = [];

  const edit = (path: string, content: string | null, message?: string) =>
    commit(path, content === null ? null : (at) => writeFile(at, content), message);

  async function commit(
    path: string,
    write: ((at: string) => Promise<void>) | null,
    message = "Edit on GitHub",
  ) {
    const work = await mkdtemp(join(root, "work-"));
    try {
      const heads = await git(root, ["ls-remote", "--heads", bare, branch]);
      if (heads.trim()) await git(work, ["clone", "-q", "-b", branch, bare, "."]);
      else {
        await git(work, ["init", "-q", "-b", branch]);
        await git(work, ["remote", "add", "origin", bare]);
      }
      if (!write) await git(work, ["rm", "-q", "--", path]);
      else {
        await mkdir(dirname(join(work, path)), { recursive: true });
        await write(join(work, path));
        await git(work, ["add", "--", path]);
      }
      await git(work, ["commit", "-q", "-m", message]);
      await git(work, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  for (const [path, content] of Object.entries(options.seed ?? {}))
    await edit(path, content, "Seed");

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  const unauthorized = () =>
    json(
      {
        message: "Requires authentication",
        documentation_url: "https://docs.github.com/rest",
        status: "401",
      },
      401,
    );

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      requests.push({ method: request.method, path: url.pathname });
      if (url.pathname === "/login/oauth/access_token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        const challenge = codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const ok =
          challenge !== undefined &&
          form.get("client_id") === oauth.clientId &&
          form.get("client_secret") === oauth.clientSecret &&
          createHash("sha256").update(verifier).digest("base64url") === challenge;
        if (!ok) {
          return json({
            error: "bad_verification_code",
            error_description: "The code passed is incorrect or expired.",
            error_uri:
              "https://docs.github.com/apps/managing-oauth-apps/troubleshooting-oauth-app-access-token-request-errors/#bad-verification-code",
          });
        }
        codes.delete(form.get("code")!);
        return json({ access_token: token, token_type: "bearer", scope: "repo" });
      }
      if (request.headers.get("authorization") !== `Bearer ${token}`) return unauthorized();
      if (url.pathname === "/user") {
        return json({
          login: owner,
          id: 1,
          node_id: "MDQ6VXNlcjE=",
          type: "User",
          site_admin: false,
        });
      }
      if (url.pathname === `/repos/${repository}`) {
        return json({
          id: 1296269,
          name: "site",
          full_name: repository,
          private: true,
          default_branch: branch,
          permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
        });
      }
      if (url.pathname === `/repos/${repository}/pulls` && request.method === "GET") {
        const head = url.searchParams.get("head");
        return json(
          pulls
            .filter((p) => !head || `${owner}:${p.head}` === head)
            .map((p) => ({ ...p, state: "open", head: { ref: p.head }, base: { ref: p.base } })),
        );
      }
      if (url.pathname === `/repos/${repository}/pulls` && request.method === "POST") {
        const body = (await request.json()) as {
          title: string;
          head: string;
          base: string;
          body: string;
        };
        const exists = (await git(root, ["ls-remote", "--heads", bare, body.head])).trim();
        if (!exists) {
          return json(
            {
              message: "Validation Failed",
              errors: [{ resource: "PullRequest", field: "head", code: "invalid" }],
              documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request",
            },
            422,
          );
        }
        const number = pulls.length + 1;
        const pull = {
          number,
          ...body,
          html_url: `https://github.com/${repository}/pull/${number}`,
        };
        pulls.push(pull);
        return json(
          { ...pull, state: "open", head: { ref: body.head }, base: { ref: body.base } },
          201,
        );
      }
      return json({ message: "Not Found", documentation_url: "https://docs.github.com/rest" }, 404);
    },
  });

  return {
    apiUrl: `http://localhost:${server.port}`,
    remoteUrl: `file://${bare}`,
    repository,
    token,
    pulls,
    requests,
    oauth,
    approve(codeChallenge) {
      const code = randomBytes(10).toString("hex");
      codes.set(code, codeChallenge);
      return code;
    },
    async read(path, ref = branch) {
      try {
        return await git(bare, ["show", `${ref}:${path}`]);
      } catch {
        return null;
      }
    },
    async commitCount(ref = branch) {
      try {
        return Number((await git(bare, ["rev-list", "--count", ref])).trim());
      } catch {
        return 0;
      }
    },
    async branches() {
      return (await git(bare, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]))
        .split("\n")
        .filter(Boolean);
    },
    edit,
    link: (path, target) => commit(path, (at) => symlink(target, at)),
    async stop() {
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
}

export async function readBytes(path: string) {
  return new Uint8Array(await readFile(path));
}
