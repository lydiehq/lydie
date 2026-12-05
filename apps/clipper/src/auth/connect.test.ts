import { describe, expect, it } from "bun:test";

import type { Clip } from "../clip/build.ts";
import type { Fetch } from "../connection.ts";
import type { Deps, Store } from "../connections.ts";
import {
  accessToken,
  fromKey,
  loadConnections,
  preferredConnection,
  removeConnection,
  saveClip,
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
  const live = new Set<string>();
  const accepted = new Set<string>();
  const challenges = new Map<string, string>();
  const calls: string[] = [];
  const workspace = { id: "ws1", name: "Studio", url: "https://app.example.test/w/studio" };
  const issue = () => {
    n += 1;
    accepted.add(`at${n}`);
    live.add(`rt${n}`);
    return Response.json({
      access_token: `at${n}`,
      refresh_token: `rt${n}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "inbox:write",
      workspace,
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
      return Response.json({ client_id: "lyd_client_1" }, { status: 201 });
    }
    if (url.pathname === "/oauth/token") {
      const p = new URLSearchParams(init?.body as string);
      if (p.get("grant_type") === "authorization_code") {
        const verifier = p.get("code_verifier")!;
        const digest = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
        if (challenges.get(p.get("code")!) !== digest) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return issue();
      }
      const token = p.get("refresh_token")!;
      if (!live.delete(token)) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return issue();
    }
    if (url.pathname === "/oauth/revoke") {
      live.clear();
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
  return { fetcher, window, calls, accepted, workspace };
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
    const closed = { redirectUri: REDIRECT, open: () => Promise.reject(new Error("closed")) };
    const error = await connect({ apiUrl: API }, closed, deps(server)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).reason).toBe("cancelled");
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
    await server.fetcher(`${API}/oauth/revoke`, { method: "POST" });
    clock += 3600 * 1000;
    const error = await saveClip(connection, clip, d).catch((e: unknown) => e);
    expect((error as ConnectError).reason).toBe("revoked");
  });

  it("disconnecting forgets the workspace and ends it on the server", async () => {
    const server = fakeServer();
    const d = deps(server);
    const { id } = await connect({ apiUrl: API }, server.window, d);
    await removeConnection(id, d);
    expect(await loadConnections(d.store)).toEqual([]);
    expect(server.calls).toContain("POST /oauth/revoke");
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
