// The server of packages/host/test, with a sign-in in the browser in front of it: what a browser would open leads straight back,
// with a token that only the verifier of its challenge exchanges. And someone else, who writes in a page: `/test/…`.
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";

import { serveAccounts } from "../../../../../../packages/host/test/account-server.ts";

const behind = await serveAccounts();
const EMAIL = "gwen@example.com";
let isTextAway = false;

async function other(page: string) {
  const asked = await fetch(`${behind.address}/v1/collab/token`, {
    method: "POST",
    headers: { authorization: "Bearer ben@example.com" },
  });
  const { url, token } = (await asked.json()) as { url: string; token: string };
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({ url, token, name: page, document });
  while (!provider.synced) await Bun.sleep(10);
  return { document, provider };
}

const challenges = new Map<string, string>();

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/v1/auth/social/google") {
      const back = new URL(url.searchParams.get("return_to")!);
      if (url.searchParams.get("code_challenge_method") !== "S256")
        return new Response(null, { status: 400 });
      const token = crypto.randomUUID();
      challenges.set(token, url.searchParams.get("code_challenge")!);
      back.searchParams.set("login", token);
      return new Response(null, { status: 302, headers: { location: back.toString() } });
    }
    if (url.pathname === "/auth/one-time-token/verify") {
      const { token, code_verifier: verifier } = (await request.json()) as Record<string, string>;
      const digest = new Bun.CryptoHasher("sha256").update(verifier ?? "").digest("base64url");
      if (!token || challenges.get(token) !== digest)
        return Response.json({ code: "INVALID_TOKEN" }, { status: 400 });
      challenges.delete(token);
      const answer = await fetch(`${behind.address}/auth/sign-in/email`, {
        method: "POST",
        body: JSON.stringify({ email: EMAIL }),
      });
      const { token: session, user } = (await answer.json()) as { token: string; user: unknown };
      return Response.json({ session: { token: session }, user });
    }
    if (url.pathname === "/test/away") {
      isTextAway = true;
      return new Response("ok");
    }
    // Writes `text` at the start of the last block, and says who has written in the page up to then.
    if (url.pathname === "/test/write") {
      const { document, provider } = await other(url.searchParams.get("page")!);
      const writers = [...Y.decodeStateVector(Y.encodeStateVector(document))].sort(
        ([a], [b]) => a - b,
      );
      const blocks = document.getXmlFragment("default");
      const line = blocks.get(blocks.length - 1) as Y.XmlElement;
      (line.get(0) as Y.XmlText).insert(0, url.searchParams.get("text")!);
      while (provider.hasUnsyncedChanges) await Bun.sleep(10);
      provider.destroy();
      return Response.json(writers);
    }
    if (isTextAway && url.pathname === "/v1/collab/token")
      return new Response(null, { status: 503 });
    return fetch(`${behind.address}${url.pathname}${url.search}`, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
  },
});
console.log(`http://localhost:${server.port}`);
