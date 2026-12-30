// The two things the plugin does with a page: save it as a file, or print it.
import type { AppApi } from "@lydie/plugin-api";

import {
  DEFAULT_MARGIN_MM,
  fileName,
  markdownFile,
  pageFragment,
  renderBody,
  standaloneHtml,
} from "./document.ts";
import type { ExportPage, Layout } from "./document.ts";
import { printFragment } from "./print.ts";
import type { Settings } from "./settings.ts";

export type Outcome = "saved" | "printed" | "cancelled";

export async function printPage(
  app: AppApi,
  page: ExportPage,
  settings: Settings,
  layout: Layout,
): Promise<Outcome> {
  const body = await renderBody(app, page);
  await printFragment(pageFragment(page, body, layout, app.editor.escapeHtml), {
    title: page.title,
    paper: settings.paper,
    marginMm: DEFAULT_MARGIN_MM,
  });
  return "printed";
}

export async function exportPage(
  app: AppApi,
  page: ExportPage,
  settings: Settings,
  layout: Layout,
): Promise<Outcome> {
  const { escapeHtml } = app.editor;
  if (settings.format === "markdown") {
    const saved = await app.saveFile({
      defaultName: fileName(page.title, "md"),
      content: markdownFile(page, layout),
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    return saved ? "saved" : "cancelled";
  }
  const fragment = pageFragment(page, await renderBody(app, page), layout, escapeHtml);
  if (settings.format === "html") {
    const saved = await app.saveFile({
      defaultName: fileName(page.title, "html"),
      content: standaloneHtml(fragment, page.title, escapeHtml, { paper: settings.paper }),
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    return saved ? "saved" : "cancelled";
  }
  // A browser has no way to make a PDF but its print dialog, which saves one.
  if (!app.pdf) {
    await printFragment(fragment, {
      title: page.title,
      paper: settings.paper,
      marginMm: DEFAULT_MARGIN_MM,
    });
    return "printed";
  }
  const content = await app.pdf.fromHtml(standaloneHtml(fragment, page.title, escapeHtml, null), {
    paper: settings.paper,
    margin: DEFAULT_MARGIN_MM,
    pageNumbers: settings.pageNumbers,
  });
  const saved = await app.saveFile({
    defaultName: fileName(page.title, "pdf"),
    content,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return saved ? "saved" : "cancelled";
}
