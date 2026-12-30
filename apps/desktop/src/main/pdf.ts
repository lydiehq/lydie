import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { PdfOptions } from "@lydie/platform";
import { BrowserWindow, session } from "electron";

import { printOptions } from "./pdf-options.ts";

// The document is the app's own HTML, but its text comes from pages: it loads in a window that
// runs no scripts, in a session of its own that keeps nothing and fetches only the file itself,
// inline data and https images.
export async function htmlToPdf(html: string, options: PdfOptions): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "lydie-pdf-"));
  const file = join(dir, "page.html");
  const own = pathToFileURL(file).href;
  const ses = session.fromPartition(`pdf-${crypto.randomUUID()}`, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.webRequest.onBeforeRequest((details, callback) => {
    const { url } = details;
    callback({ cancel: !(url === own || url.startsWith("data:") || url.startsWith("https:")) });
  });
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: {
      session: ses,
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  try {
    await writeFile(file, html, "utf8");
    await win.loadFile(file);
    return new Uint8Array(await win.webContents.printToPDF(printOptions(options)));
  } finally {
    win.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}
