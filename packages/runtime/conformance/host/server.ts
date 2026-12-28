// The server the network's cases talk to: `bun conformance/host/server.ts [port]` prints its address. In a
// browser, that address is a page that runs the suite and shows what failed.
import { createServer } from "node:net";
import { join } from "node:path";

type Streaming = { goOn(): void; isLeft: boolean };

export async function serveHostSuite(port = 0) {
  const streams = new Map<string, Streaming>();
  const sent = new Set<string>();
  const text = (body: string, init?: ResponseInit) => new Response(body, init);

  function stream(id: string): Response {
    const encoder = new TextEncoder();
    let goOn!: () => void;
    const asked = new Promise<void>((resolve) => (goOn = resolve));
    const state: Streaming = { goOn, isLeft: false };
    streams.set(id, state);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode("first\n"));
        await asked;
        if (state.isLeft) return;
        const rest = encoder.encode("second €\nthird\n");
        // In the middle of a character.
        controller.enqueue(rest.slice(0, 8));
        await Bun.sleep(20);
        controller.enqueue(rest.slice(8));
        controller.close();
      },
      cancel() {
        state.isLeft = true;
      },
    });
    return new Response(body, { headers: { "content-type": "application/octet-stream" } });
  }

  // Promises ten bytes, sends three and hangs up, which `Bun.serve` cannot be made to do.
  const cutting = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 10\r\nAccess-Control-Allow-Origin: *\r\n\r\nabc",
        () => setTimeout(() => socket.destroy(), 20),
      );
    });
  });
  await new Promise<void>((resolve) => cutting.listen(0, resolve));
  const cut = `http://localhost:${(cutting.address() as { port: number }).port}/`;

  // A port that was free a moment ago. Browsers refuse the well-known ones without asking.
  const gone = createServer();
  await new Promise<void>((resolve) => gone.listen(0, resolve));
  const nobody = `localhost:${(gone.address() as { port: number }).port}`;
  await new Promise((resolve) => gone.close(resolve));

  const server = Bun.serve({
    port,
    idleTimeout: 60,
    async fetch(request, serving) {
      const { pathname, search, searchParams } = new URL(request.url);
      const id = searchParams.get("id") ?? "";
      const { headers } = request;
      switch (pathname) {
        case "/":
          return text(PAGE, { headers: { "content-type": "text/html" } });
        case "/suite.js":
          return text(await suite(), { headers: { "content-type": "text/javascript" } });
        case "/echo":
          return Response.json({
            method: request.method,
            query: search,
            type: headers.get("content-type"),
            lydie: headers.get("x-lydie"),
            bytes: new Uint8Array(await request.arrayBuffer()).toHex(),
          });
        case "/bytes":
          return new Response(Uint8Array.from([0, 255, 128, 254, 255]), {
            headers: { "X-Mixed-Case": "Value" },
          });
        case "/refused":
          return Response.json({ error: { code: "no" } }, { status: 422 });
        case "/empty":
          return new Response(null, { status: 204 });
        case "/stream":
          return stream(id);
        case "/go-on":
          streams.get(id)?.goOn();
          return text("");
        case "/left":
          return text(streams.get(id)?.isLeft ? "yes" : "no");
        case "/never":
          return new Promise(() => {});
        case "/cut":
          return text(cut);
        case "/nobody":
          return text(nobody);
        case "/elsewhere":
          return new Response(null, { status: 302, headers: { location: `/landed?id=${id}` } });
        case "/landed":
          sent.add(id);
          return text("landed");
        case "/seen":
          return text(sent.has(id) ? "yes" : "no");
        case "/cookie":
          return text(headers.get("cookie") ?? "none", {
            headers: { "set-cookie": "session=kept; Path=/" },
          });
        case "/socket":
          return serving.upgrade(request) ? undefined : text("No socket", { status: 400 });
      }
      return text("Not found", { status: 404 });
    },
    websocket: {
      message(socket, message) {
        if (message === "close me") socket.close(4403, "forbidden");
        else if (message === "vanish") socket.terminate();
        else socket.send(message);
      },
    },
  });
  return {
    address: `http://localhost:${server.port}`,
    async stop() {
      cutting.close();
      await server.stop(true);
    },
  };
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Running</title><pre id="results"></pre>
<script type="module" src="/suite.js"></script>`;

async function suite(): Promise<string> {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "page.ts")],
    target: "browser",
  });
  return outputs[0]!.text();
}

if (import.meta.main) {
  const { address } = await serveHostSuite(Number(process.argv[2] ?? 0));
  console.log(address);
}
