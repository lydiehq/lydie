// Where a sign-in in the system browser comes back to: this app, listening on this computer for
// the length of one attempt (RFC 8252, 7.3). Electron-free.
//
// A deep link depends on the system knowing the app's scheme, which an AppImage, a sandboxed
// browser or a dismissed "open this link?" prompt all break without the app noticing. This needs
// none of it, and the address only reaches the computer the browser runs on.
import { createServer } from "node:http";

export const RETURN_HOST = "127.0.0.1";
export const RETURN_PATH = "/auth/callback";

// `stale`: not the attempt that is waiting (an old tab, a reload, another page's link).
export type ReturnOutcome = "signed-in" | "failed" | "stale";

export type ReturnListener = { url: string; close(): void };

export type ListenForReturn = (
  take: (url: URL) => Promise<ReturnOutcome>,
) => Promise<ReturnListener>;

const PAGES: Record<ReturnOutcome, { title: string; text: string }> = {
  "signed-in": {
    title: "Signed in to Lydie",
    text: "You can close this tab and return to Lydie.",
  },
  failed: {
    title: "Signing in did not work",
    text: "Return to Lydie and try again.",
  },
  stale: {
    title: "This sign-in is no longer waiting",
    text: "Return to Lydie and start again.",
  },
};

function page(outcome: ReturnOutcome): string {
  const { title, text } = PAGES[outcome];
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 22rem; padding: 2rem; text-align: center; }
  h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
  p { margin: 0; opacity: 0.7; }
</style>
<main><h1>${title}</h1><p>${text}</p></main>
</html>
`;
}

export const listenForReturn: ListenForReturn = (take) =>
  new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const send = (status: number, type: string, body: string) => {
        response.writeHead(status, {
          "content-type": type,
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          // The listener closes with the attempt; a kept-alive connection would hold it open.
          connection: "close",
        });
        response.end(body);
      };
      const { port } = server.address() as { port: number };
      const origin = `http://${RETURN_HOST}:${port}`;
      let url: URL | null = null;
      try {
        url = new URL(request.url ?? "", origin);
      } catch {
        // answered below
      }
      // A page elsewhere that resolves its own name to this computer names itself in Host.
      if (
        !url ||
        request.method !== "GET" ||
        request.headers.host !== `${RETURN_HOST}:${port}` ||
        url.pathname !== RETURN_PATH
      ) {
        send(404, "text/plain; charset=utf-8", "Not found");
        return;
      }
      take(url).then(
        (outcome) => send(200, "text/html; charset=utf-8", page(outcome)),
        () => send(200, "text/html; charset=utf-8", page("failed")),
      );
    });
    server.once("error", reject);
    server.listen(0, RETURN_HOST, () => {
      server.off("error", reject);
      // Never the reason the app stays alive.
      server.unref();
      const { port } = server.address() as { port: number };
      resolve({
        url: `http://${RETURN_HOST}:${port}${RETURN_PATH}`,
        close() {
          // Requests being answered finish; nothing new is accepted.
          server.close();
          server.closeIdleConnections();
        },
      });
    });
  });
