// A hosted server as far as an account on a phone needs one: any email signs in, each has one workspace, every
// page's text is a line and an image, and changes are taken. It syncs no pages.
import { parse } from "@lydie/markdown";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { startTestCollabServer } from "../../sync/test/collab-server.ts";

const IMAGE_ID = "00000000-0000-4000-8000-0000000000aa";
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// The same each time, so that an account that signs in again finds its workspace.
const idOf = (text: string) => {
  const hex = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export async function serveAccounts() {
  const collab = await startTestCollabServer();
  const text = new Y.Doc();
  prosemirrorToYXmlFragment(parse("Under the image\n").doc, text.getXmlFragment("default"));
  // A block of its own, as the web's editor writes it.
  const image = new Y.XmlElement("image");
  image.setAttribute("src", `attachment:${IMAGE_ID}`);
  image.setAttribute("alt", "Beach");
  text.getXmlFragment("default").insert(0, [image]);
  const body = Y.encodeStateAsUpdate(text);
  const kept = collab.stored.get.bind(collab.stored);
  collab.stored.get = (page) => kept(page) ?? body;

  const images: string[] = [];
  // What each request says of the app it is from.
  const callers: { path: string; agent: string | null; client: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname, origin } = new URL(request.url);
      callers.push({
        path: pathname,
        agent: request.headers.get("user-agent"),
        client: request.headers.get("lydie-client"),
      });
      if (pathname.startsWith("/images/")) {
        images.push(pathname);
        return new Response(PIXEL, {
          headers: { "content-type": "image/png", "cache-control": "private, max-age=3600" },
        });
      }
      // Asked before the socket for the text of pages is opened.
      if (pathname === "/health") return new Response("ok");
      const sent = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (pathname === "/auth/sign-in/email") {
        const email = String(sent?.email);
        return Response.json({ token: email, user: userOf(email) });
      }
      const email = request.headers.get("authorization")?.replace(/^Bearer /, "");
      if (!email) return Response.json(null, { status: 401 });
      const now = "2026-12-01T00:00:00.000Z";
      const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
      if (pathname === "/auth/get-session") return Response.json({ user: userOf(email) });
      if (pathname === "/v1/workspaces")
        return Response.json({
          workspaces: [
            {
              id: idOf(`workspace of ${email}`),
              name: `Notes of ${email}`,
              slug: idOf(email).slice(0, 8),
              role: "owner",
              createdAt: now,
              updatedAt: now,
            },
          ],
        });
      if (pathname === "/v1/collab/token")
        return Response.json({
          url: collab.url.replace("127.0.0.1", "localhost"),
          token: email,
          expiresAt,
        });
      // The stream it leads to is not here.
      if (pathname === "/v1/sync/token")
        return Response.json({ endpoint: origin, token: email, expiresAt });
      if (pathname === `/v1/attachments/${IMAGE_ID}/download-url`)
        return Response.json({ url: `${origin}/images/${userOf(email).id}.png`, expiresAt });
      if (pathname === "/v1/sync/upload") {
        const operations = (sent?.operations ?? []) as { id: string; operation: string }[];
        return Response.json({
          results: operations.map(({ id, operation }) => ({ id, operation, status: "applied" })),
        });
      }
      if (pathname.startsWith("/auth/")) return Response.json({ success: true });
      const error = { code: "unavailable", message: `Not here: ${pathname}` };
      return Response.json({ error }, { status: 503 });
    },
  });
  return {
    address: `http://localhost:${server.port}`,
    // The images that were asked for.
    images,
    callers,
    async stop() {
      await server.stop(true);
      await collab.stop();
    },
  };
}

const userOf = (email: string) => ({ id: idOf(email), email, name: email.split("@")[0]! });
