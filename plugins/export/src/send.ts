// A page handed to a shortcut or a program on this computer (`app.sendTo`, desktop): its data as
// a JSON file, a PDF, its Markdown, whichever the target takes.
import type { AppApi, SendFile, SendTarget } from "@lydie/plugin-api";

import {
  DEFAULT_MARGIN_MM,
  fileName,
  markdownFile,
  pageFragment,
  readPage,
  renderBody,
  standaloneHtml,
} from "./document.ts";
import type { ExportPage, Layout } from "./document.ts";
import { loadProperties, loadSettings } from "./settings.ts";

// The JSON a target gets. `properties` are the page's values as the app shows them (computed
// ones too, which the Markdown file does not have), by the key they have in the file.
export type PagePayload = {
  version: 1;
  id: string;
  title: string;
  properties: Record<string, string>;
  // Each property's name as shown, by the same key.
  names: Record<string, string>;
  markdown: string;
  html: string;
};

export function pagePayload(page: ExportPage, html: string): PagePayload {
  return {
    version: 1,
    id: page.id,
    title: page.title,
    properties: Object.fromEntries(page.values.map((v) => [v.key, v.text])),
    names: Object.fromEntries(page.values.map((v) => [v.key, v.name])),
    markdown: page.markdown,
    html,
  };
}

export async function sendFiles(
  app: AppApi,
  page: ExportPage,
  target: SendTarget,
  layout: Layout,
  paper: "a4" | "letter",
): Promise<SendFile[]> {
  const { escapeHtml } = app.editor;
  const fragment = pageFragment(page, await renderBody(app, page), layout, escapeHtml);
  const files: SendFile[] = [];
  for (const part of target.parts) {
    if (part === "json") {
      files.push({
        part,
        name: fileName(page.title, "json"),
        content: `${JSON.stringify(pagePayload(page, fragment), null, 2)}\n`,
      });
    } else if (part === "markdown") {
      files.push({ part, name: fileName(page.title, "md"), content: markdownFile(page, layout) });
    } else if (app.pdf) {
      files.push({
        part,
        name: fileName(page.title, "pdf"),
        content: await app.pdf.fromHtml(standaloneHtml(fragment, page.title, escapeHtml, null), {
          paper,
          margin: DEFAULT_MARGIN_MM,
        }),
      });
    }
  }
  return files;
}

// Sends the page as the export dialog was last set (paper, title, properties), and says how it went.
export async function sendPage(app: AppApi, documentId: string, target: SendTarget): Promise<void> {
  if (!app.sendTo) return;
  try {
    const page = await readPage(app, documentId);
    if (!page) throw new Error("This page cannot be read");
    const settings = loadSettings(app.storage, navigator.language);
    const files = await sendFiles(
      app,
      page,
      target,
      { title: settings.title, properties: loadProperties(app.storage, page.collectionId) },
      settings.paper,
    );
    const result = await app.sendTo.run(target.id, files);
    if (!result.ok) throw new Error(result.output || `${target.name} failed`);
    app.notify({ title: `Sent “${page.title}” to ${target.name}`, kind: "success" });
  } catch (error) {
    app.notify({
      title: `Could not send to ${target.name}`,
      description:
        error instanceof Error ? error.message.replace(/^\[lydie:[a-z-]+\] /, "") : String(error),
      kind: "error",
    });
  }
}

// A line of arguments as a list: split at spaces, with "double quotes" around one that has some.
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]!);
  return out;
}
