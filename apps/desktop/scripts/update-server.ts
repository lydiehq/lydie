// The update server of update-test.ts: folders over HTTP (a file comes from the first that has it), answering as GitHub's asset storage does
// (one range per request; several get a 501), with two ways to go wrong.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";

// - damaged: one byte of every answer with the installer is wrong, in ranges and in full.
// - no-ranges: no blockmaps and no ranges, so only a full download works.
export type ServerMode = "normal" | "damaged" | "no-ranges";
export type ServedRequest = { path: string; range?: string; status: number; bytes: number };

export async function startUpdateServer(options: {
  dirs: readonly string[];
  port: number;
  installer: string;
}) {
  let mode: ServerMode = "normal";
  let requests: ServedRequest[] = [];
  const find = (name: string) =>
    options.dirs
      .map((dir) => join(dir, name))
      .find((file) => existsSync(file) && statSync(file).isFile());
  const size = statSync(find(options.installer)!).size;

  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const range = request.headers.range;
    const log = (status: number, bytes: number) => {
      requests.push({ path, ...(range ? { range } : {}), status, bytes });
    };
    const refuse = (status: number) => {
      log(status, 0);
      response.writeHead(status).end();
    };

    const name = basename(path);
    const file = path === `/${name}` && name ? find(name) : undefined;
    if (!file) return refuse(404);
    if (mode === "no-ranges" && name.endsWith(".blockmap")) return refuse(404);
    if (mode === "no-ranges" && range) return refuse(501);

    const total = statSync(file).size;
    let start = 0;
    let end = total - 1;
    if (range) {
      if (range.includes(",")) return refuse(501);
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match) return refuse(416);
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), total - 1);
      if (start > end) return refuse(416);
    }
    const length = end - start + 1;
    log(range ? 206 : 200, length);
    response.writeHead(range ? 206 : 200, {
      "accept-ranges": "bytes",
      "content-length": length,
      "content-type": "application/octet-stream",
      ...(range ? { "content-range": `bytes ${start}-${end}/${total}` } : {}),
    });

    if (mode === "damaged" && name === options.installer) {
      const middle = start + Math.floor(length / 2);
      let position = start;
      createReadStream(file, { start, end })
        .on("data", (data) => {
          const chunk = data as Buffer;
          const offset = middle - position;
          if (offset >= 0 && offset < chunk.length) chunk[offset] = chunk[offset]! ^ 0xff;
          position += chunk.length;
          response.write(chunk);
        })
        .on("end", () => response.end());
      return;
    }
    createReadStream(file, { start, end }).pipe(response);
  });
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", done);
  });

  return {
    mode(next: ServerMode) {
      mode = next;
    },
    reset() {
      requests = [];
    },
    requests: (): readonly ServedRequest[] => requests,
    // What was served of the installer.
    summary() {
      const installer = requests.filter((request) => request.path === `/${options.installer}`);
      return {
        ranges: installer.filter((request) => request.status === 206).length,
        full: installer.filter((request) => request.status === 200).length,
        bytes: installer.reduce((sum, request) => sum + request.bytes, 0),
        size,
      };
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
