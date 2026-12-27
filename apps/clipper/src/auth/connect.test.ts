import { describe, expect, it } from "bun:test";

import type { Clip } from "../clip/build.ts";
import type { Fetch } from "../connection.ts";
import type { Deps, Store } from "../connections.ts";
import {
  accessToken,
  connectionId,
  fromKey,
  loadConnections,
  preferredConnection,
  refreshingFetch,
  removeConnection,
  saveClip,
  serverSetting,
  setServerSetting,
} from "../connections.ts";
import { connect } from "./connect.ts";
import { authorizeUrl, ConnectError, readRedirect } from "./oauth.ts";

const API = "https://api.example.test";
const REDIRECT = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/";

function memoryStore(
  initial: Record<string, unknown> = {},
): Store & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = structuredClone(initial);
  return {
    data,
    get: async (key) => structuredClone(data[key]),
    set: async (key, value) => {
      data[key] = structuredClone(value);
    },
    remove: async (key) => {
      delete data[key];
    },
  };
}

// A Lydie core's OAuth endpoints and inbox, enough for the clipper: it approves every request
// for workspace `ws1`, rotates refresh tokens and refuses a used one, as the real one does.
function fakeServer() {
  let n = 0;
  let clients = 0;
  // Refresh tokens that still work, and the grant each belongs to.
  const live = new Map<string, number>();
  const accepted = new Set<string>();
  const challenges = new Map<string, string>();
  const calls: string[] = [];
  const workspaces = new Map<number, string>();
  const workspace = { id: "ws1", name: "Studio", url: "https://app.example.test/w/studio" };
  // What the token endpoint answers instead, when set.
  const token: { answer: (() => Response) | null } = { answer: null };
  const issue = (grant: number, workspaceId: string) => {
    n += 1;
    accepted.add(`at${n}`);
    live.set(`rt${n}`, grant);
    workspaces.set(grant, workspaceId);
    return Response.json({
      access_token: `at${n}`,
      refresh_token: `rt${n}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "inbox:write",
      workspace: { ...workspace, id: workspaceId },
    });
  };
  const fetcher: Fetch = async (input, init) => {
    const url = new URL(input);
    calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: API,
        authorization_endpoint: `${API}/oauth/authorize`,
        token_endpoint: `${API}/oauth/token`,
        registration_endpoint: `${API}/oauth/register`,
        revocation_endpoint: `${API}/oauth/revoke`,
      });
    }
    if (url.pathname === "/oauth/register") {
      const body = JSON.parse(init?.body as string) as { redirect_uris: string[] };
      expect(body.redirect_uris).toEqual([REDIRECT]);
      return Response.json({ client_id: `lyd_client_${++clients}` }, { status: 201 });
    }
    if (url.pathname === "/oauth/token") {
      if (token.answer) return token.answer();
      const p = new URLSearchParams(init?.body as string);
      if (p.get("grant_type") === "authorization_code") {
        const verifier = p.get("code_verifier")!;
        const digest = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
        if (challenges.get(p.get("code")!) !== digest) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return issue(n + 1, workspace.id);
      }
      const used = p.get("refresh_token")!;
      const grant = live.get(used);
      if (grant === undefined) return Response.json({ error: "invalid_grant" }, { status: 400 });
      live.delete(used);
      return issue(grant, workspaces.get(grant)!);
    }
    if (url.pathname === "/oauth/revoke") {
      const grant = live.get(new URLSearchParams(init?.body as string).get("token")!);
      for (const [refresh, of] of live) if (of === grant) live.delete(refresh);
      return new Response(null, { status: 200 });
    }
    if (url.pathname === "/v1/workspaces/ws1/inbox") {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? "";
      if (!accepted.has(auth.replace("Bearer ", ""))) {
        return Response.json({ error: { code: "unauthorized", message: "no" } }, { status: 401 });
      }
      return Response.json({ inboxId: "inbox", documentId: "doc1", created: true });
    }
    return new Response("", { status: 404 });
  };
  // The sign-in window: the consent page approves and sends the browser to the redirect URI.
  const window = {
    redirectUri: REDIRECT,
    opened: [] as string[],
    async open(authorize: string) {
      this.opened.push(authorize);
      const q = new URL(authorize).searchParams;
      const code = `code${this.opened.length}`;
      challenges.set(code, q.get("code_challenge")!);
      const back = new URL(q.get("redirect_uri")!);
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state")!);
      back.searchParams.set("iss", API);
      return back.toString();
    },
  };
  return { fetcher, window, calls, accepted, workspace, live, token };
}

const clip: Clip = {
  type: "article",
  title: "A post",
  markdown: "Text\n",
  url: "https://example.com/post",
  properties: {},
};

function deps(server: ReturnType<typeof fakeServer>, store = memoryStore(), now = () => 1_000_000) {
  return { store, fetcher: server.fetcher, now } satisfies Deps;
}

describe("connect", () => {
  it("registers once, signs in with PKCE and keeps the workspace it names", async () => {
    const server = fakeServer();
    const d = deps(server);
    const connection = await connect({ apiUrl: `${API}/v1/` }, server.window, d);
    expect(connection).toMatchObject({
      id: `${API}#ws1`,
      apiUrl: API,
      workspace: server.workspace,
      auth: { kind: "oauth", clientId: "lyd_client_1", accessToken: "at1", refreshToken: "rt1" },
    });
    const asked = new URL(server.window.opened[0]!);
    expect(asked.searchParams.get("scope")).toBe("inbox:write");
    expect(asked.searchParams.get("code_challenge_method")).toBe("S256");
    expect(asked.searchParams.has("prompt")).toBe(false);
    expect(await loadConnections(d.store)).toHaveLength(1);

    // Again (another workspace): the client is reused and the consent page asked for.
    await connect({ apiUrl: API, chooseWorkspace: true }, server.window, d);
    expect(server.calls.filter((c) => c.endsWith("/oauth/register"))).toHaveLength(1);
    expect(new URL(server.window.opened[1]!).searchParams.get("prompt")).toBe("consent");
    // Same workspace: replaced, not added twice.
    expect(await loadConnections(d.store)).toHaveLength(1);
  });

  it("a closed window is a cancellation", async () => {
    const server = fakeServer();
    const closed = {
      redirectUri: REDIRECT,
      open: () => Promise.reject(new Error("The user did not approve access.")),
    };
    const error = await connect({ apiUrl: API }, closed, deps(server)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).reason).toBe("cancelled");
  });

  const notLoaded = () => Promise.reject(new Error("Authorization page could not be loaded."));

  it("a sign-in page that doesn't load is a failure the person sees", async () => {
    const server = fakeServer();
    const window = { redirectUri: REDIRECT, open: notLoaded };
    const error = await connect({ apiUrl: API }, window, deps(server)).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: "failed" });
    expect((error as Error).message).toContain("Couldn’t reach Lydie");
  });

  it("a client the server no longer knows is registered again, once", async () => {
    const server = fakeServer();
    const d = deps(server);
    await connect({ apiUrl: API }, server.window, d);
    const opened: (string | null)[] = [];
    const window = (accepts: string | null) => ({
      redirectUri: REDIRECT,
      open(url: string) {
        const client = new URL(url).searchParams.get("client_id");
        opened.push(client);
        return client === accepts ? server.window.open(url) : notLoaded();
      },
    });
    const connection = await connect({ apiUrl: API }, window("lyd_client_2"), d);
    expect(connection.auth).toMatchObject({ clientId: "lyd_client_2" });
    expect(opened).toEqual(["lyd_client_1", "lyd_client_2"]);

    opened.length = 0;
    const error = await connect({ apiUrl: API }, window(null), d).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: "failed" });
    expect(opened).toEqual(["lyd_client_2", "lyd_client_3"]);
  });

  it("a workspace connected again: the connection it replaces is ended on the server", async () => {
    const server = fakeServer();
    const d = deps(server);
    await connect({ apiUrl: API }, server.window, d);
    await connect({ apiUrl: API }, server.window, d);
    expect([...server.live.keys()]).toEqual(["rt2"]);
    const [stored] = await loadConnections(d.store);
    expect(stored?.auth).toMatchObject({ refreshToken: "rt2" });
  });

  it("a refused code is told in the server's words, not as signed out", async () => {
    const server = fakeServer();
    server.token.answer = () =>
      Response.json(
        { error: "invalid_grant", error_description: "This code has expired" },
        { status: 400 },
      );
    const error = await connect({ apiUrl: API }, server.window, deps(server)).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ reason: "failed", message: "This code has expired" });
  });
});

describe("readRedirect", () => {
  const expected = { state: "s", issuer: API };
  const back = (params: Record<string, string>) =>
    `${REDIRECT}?${new URLSearchParams(params).toString()}`;

  it("returns the code of a matching answer", () => {
    expect(readRedirect(back({ code: "c", state: "s", iss: API }), expected)).toBe("c");
  });

  it("refuses another request's answer, another server's, and says so when denied", () => {
    const reason = (url: string) => {
      try {
        readRedirect(url, expected);
        return "none";
      } catch (e) {
        return (e as ConnectError).reason;
      }
    };
    expect(reason(back({ code: "c", state: "other" }))).toBe("failed");
    expect(reason(back({ code: "c", state: "s", iss: "https://evil.test" }))).toBe("failed");
    expect(reason(back({ error: "access_denied", state: "s" }))).toBe("denied");
  });

  it("keeps what the server has to say to the person", () => {
    const error_description = "The clipper is in alpha.";
    expect(() =>
      readRedirect(back({ error: "access_denied", state: "s", error_description }), expected),
    ).toThrow(error_description);
  });
});

describe("authorizeUrl", () => {
  it("keeps the endpoint's own query", () => {
    const url = new URL(
      authorizeUrl(
        {
          issuer: API,
          authorization_endpoint: `${API}/oauth/authorize?tenant=x`,
          token_endpoint: `${API}/oauth/token`,
        },
        { clientId: "c", redirectUri: REDIRECT, challenge: "ch", state: "st" },
      ),
    );
    expect(url.searchParams.get("client_id")).toBe("c");
    expect(url.pathname).toBe("/oauth/authorize");
  });
});

describe("tokens", () => {
  it("refreshes an expiring token once, even when two pages ask at the same time", async () => {
    const server = fakeServer();
    let clock = 1_000_000;
    const d = deps(server, memoryStore(), () => clock);
    const { id } = await connect({ apiUrl: API }, server.window, d);
    expect(await accessToken(id, d)).toBe("at1");
    clock += 3600 * 1000;
    const [a, b] = await Promise.all([accessToken(id, d), accessToken(id, d)]);
    expect(a).toBe("at2");
    expect(b).toBe("at2");
    expect(server.calls.filter((c) => c === "POST /oauth/token")).toHaveLength(2);
  });

  it("a refused token is refreshed and the clip sent again", async () => {
    const server = fakeServer();
    const d = deps(server);
    const connection = await connect({ apiUrl: API }, server.window, d);
    server.accepted.delete("at1");
    const saved = await saveClip(connection, clip, d);
    expect(saved.documentId).toBe("doc1");
    expect(server.calls.filter((c) => c.endsWith("/inbox"))).toHaveLength(2);
  });

  it("an ended connection asks to connect again", async () => {
    const server = fakeServer();
    let clock = 1_000_000;
    const d = deps(server, memoryStore(), () => clock);
    const connection = await connect({ apiUrl: API }, server.window, d);
    await server.fetcher(`${API}/oauth/revoke`, { method: "POST", body: "token=rt1" });
    clock += 3600 * 1000;
    const error = await saveClip(connection, clip, d).catch((e: unknown) => e);
    expect((error as ConnectError).reason).toBe("revoked");
  });

  it("two workspaces refreshing at once both keep their new tokens", async () => {
    const server = fakeServer();
    let clock = 1_000_000;
    const d = deps(server, memoryStore(), () => clock);
    await connect({ apiUrl: API }, server.window, d);
    server.workspace.id = "ws2";
    await connect({ apiUrl: API }, server.window, d);
    clock += 3600 * 1000;
    await Promise.all(["ws1", "ws2"].map((id) => accessToken(connectionId(API, id), d)));
    const stored = (await loadConnections(d.store)).map((c) =>
      c.auth.kind === "oauth" ? c.auth.refreshToken : "",
    );
    expect(stored.toSorted()).toEqual([...server.live.keys()].toSorted());
  });

  it("a server in trouble is not a sign-out", async () => {
    const server = fakeServer();
    let clock = 1_000_000;
    const d = deps(server, memoryStore(), () => clock);
    const connection = await connect({ apiUrl: API }, server.window, d);
    clock += 3600 * 1000;
    server.token.answer = () => new Response("Bad gateway", { status: 502 });
    const error = await saveClip(connection, clip, d).catch((e: unknown) => e);
    expect(error).toMatchObject({
      reason: "failed",
      message: "Lydie had a problem. Try again in a moment.",
    });
    server.token.answer = null;
    expect((await saveClip(connection, clip, d)).documentId).toBe("doc1");
  });

  it("requests refused together refresh the token once and are sent again", async () => {
    const server = fakeServer();
    const d = deps(server);
    const connection = await connect({ apiUrl: API }, server.window, d);
    server.accepted.delete("at1");
    const send = refreshingFetch(connection, d);
    const inbox = `${API}/v1/workspaces/ws1/inbox`;
    const init = { method: "POST", headers: { Authorization: "Bearer at1" } };
    const answers = await Promise.all([send(inbox, init), send(inbox, init), send(inbox, init)]);
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
    expect([...server.live.keys()]).toEqual(["rt2"]);
  });

  it("disconnecting forgets the workspace and ends it on the server", async () => {
    const server = fakeServer();
    const d = deps(server);
    const { id } = await connect({ apiUrl: API }, server.window, d);
    await removeConnection(id, d);
    expect(await loadConnections(d.store)).toEqual([]);
    expect(server.calls).toContain("POST /oauth/revoke");
  });

  it("another server is signed in to until its last workspace is disconnected", async () => {
    const server = fakeServer();
    const d = deps(server);
    const first = await connect({ apiUrl: API }, server.window, d);
    server.workspace.id = "ws2";
    const second = await connect({ apiUrl: API }, server.window, d);
    await setServerSetting(API, d.store);
    await removeConnection(first.id, d);
    expect(await serverSetting(d.store)).toBe(API);
    await removeConnection(second.id, d);
    expect(await serverSetting(d.store)).toBe("https://api.lydie.co");
  });
});

describe("stored connections", () => {
  it("the first version's clipper key becomes a connection", async () => {
    const store = memoryStore({
      connection: { apiUrl: "https://api.lydie.co/v1", workspaceId: "w", token: " t " },
    });
    const list = await loadConnections(store);
    expect(list).toEqual([
      fromKey({ apiUrl: "https://api.lydie.co", workspaceId: "w", token: "t" }),
    ]);
    expect(store.data.connection).toBeUndefined();
    expect((await preferredConnection(list, store))?.id).toBe("https://api.lydie.co#w");
  });

  it("the popup offers the last one saved to", async () => {
    const server = fakeServer();
    const d = deps(server);
    const key = fromKey({ apiUrl: API, workspaceId: "other", token: "t" });
    const store = d.store;
    await store.set("connections", [key]);
    const connection = await connect({ apiUrl: API }, server.window, d);
    expect((await preferredConnection(await loadConnections(store), store))?.id).toBe(
      connection.id,
    );
  });
});
