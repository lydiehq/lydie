// Evernote exports (.enex, one per notebook) as an import plan: each notebook is a collection
// whose pages are its notes, with tags, dates and the source as properties. Attachments are files
// of their note's page.

import { contentTypeOfFile } from "@lydie/plugin-api";
import type { PropertyValue } from "@lydie/plugin-api/databases";
import { importFileRef, importLink, importName, newImportId } from "@lydie/plugin-api/import";
import type {
  ImportFile,
  ImportPage,
  ImportPlan,
  ImportProperty,
  ImportReadContext,
  ImportWarning,
} from "@lydie/plugin-api/import";

import { prepareBody } from "./body.ts";
import { EnexError, readEnex } from "./enex.ts";
import type { EnexNote, EnexResource } from "./enex.ts";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  "audio/mpeg": "mp3",
  "audio/x-m4a": "m4a",
  "text/plain": "txt",
  "application/msword": "doc",
  "application/vnd.evernote.ink": "ink",
};

function fileName(resource: EnexResource, index: number): string {
  if (resource.fileName) return resource.fileName;
  const kind = resource.mime.split("/")[0] === "image" ? "image" : "attachment";
  const subtype = (resource.mime.split("/")[1] ?? "").replace(/^x-/, "");
  const extension = EXTENSIONS[resource.mime] ?? (/^[a-z0-9]{1,5}$/.test(subtype) ? subtype : "");
  return `${kind}${index ? ` ${index + 1}` : ""}${extension ? `.${extension}` : ""}`;
}

// Evernote's times are UTC; a date property holds the time on the clock here.
function localTime(iso: string | null): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${day}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

type Link = { pageId: string; href: string };

// Links between notes hold ids an export does not have, so a link leads to the note titled as
// the link's text. A title is given the id of its page before the note is read; the links of
// titles no note has, or several have, are put back at the end.
class Titles {
  private ids = new Map<string, string>();
  private taken = new Set<string>();
  private twice = new Set<string>();
  readonly links = new Map<string, Link[]>();

  private key = (title: string) => title.replace(/\s+/g, " ").trim().normalize("NFC");

  idFor(title: string): string {
    const key = this.key(title);
    if (this.taken.has(key)) {
      this.twice.add(key);
      return newImportId();
    }
    this.taken.add(key);
    return this.reserve(key);
  }

  link(title: string, from: Link): string {
    const id = this.reserve(this.key(title));
    this.links.set(id, [...(this.links.get(id) ?? []), from]);
    return id;
  }

  private reserve(key: string): string {
    let id = this.ids.get(key);
    if (!id) this.ids.set(key, (id = newImportId()));
    return id;
  }

  // Ids links were made to that are no note's, or not one note's alone.
  *unresolved(): Iterable<[string, Link[]]> {
    for (const [key, id] of this.ids) {
      const links = this.links.get(id);
      if (links && (!this.taken.has(key) || this.twice.has(key))) yield [id, links];
    }
  }
}

type Notebook = {
  page: ImportPage;
  rows: { page: ImportPage; note: Omit<EnexNote, "content" | "resources" | "tasks"> }[];
};

function collection(notebook: Notebook) {
  const properties: ImportProperty[] = [];
  const add = (
    name: string,
    type: ImportProperty["type"],
    config: ImportProperty["config"],
    value: (note: Notebook["rows"][number]["note"]) => PropertyValue | undefined,
  ) => {
    const id = newImportId();
    let used = false;
    for (const row of notebook.rows) {
      const v = value(row.note);
      if (v === undefined || (Array.isArray(v) && v.length === 0)) continue;
      (row.page.values ??= {})[id] = v;
      used = true;
    }
    if (used) properties.push({ id, name, type, ...(config ? { config } : {}) });
  };

  const tags = new Map<string, string>();
  for (const row of notebook.rows) {
    for (const tag of row.note.tags) {
      const name = importName(tag, "");
      if (name && !tags.has(name.toLowerCase())) tags.set(name.toLowerCase(), name);
    }
  }
  add(
    "Tags",
    "multiSelect",
    { options: [...tags.values()].map((name) => ({ name, color: "default" as const })) },
    (note) => [
      ...new Set(note.tags.flatMap((tag) => tags.get(importName(tag, "").toLowerCase()) ?? [])),
    ],
  );
  add("Created", "date", { includeTime: true }, (note) => localTime(note.created));
  add("Updated", "date", { includeTime: true }, (note) => localTime(note.updated));
  add("Source", "url", undefined, (note) => note.sourceUrl ?? undefined);
  add("Reminder", "date", { includeTime: true }, (note) => localTime(note.reminder));
  // Everyone's own name on every note says nothing; a shared notebook has several.
  if (new Set(notebook.rows.map((row) => row.note.author).filter(Boolean)).size > 1) {
    add("Author", "text", undefined, (note) => note.author ?? undefined);
  }
  notebook.page.database = { titleName: "Note", properties };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function readEvernoteExport(
  files: readonly File[],
  context: ImportReadContext,
): Promise<ImportPlan> {
  const exports = files.filter((file) => /\.enex$/i.test(file.name));
  if (exports.length === 0)
    throw new Error("No Evernote export (.enex) was found in what you picked.");

  const warnings: ImportWarning[] = [];
  const pages: ImportPage[] = [];
  const planFiles: ImportFile[] = [];
  const titles = new Titles();
  const byId = new Map<string, ImportPage>();
  const total = exports.reduce((sum, file) => sum + file.size, 0);
  let before = 0;
  let notes = 0;

  for (const file of exports) {
    const name = file.name.replace(/\.enex$/i, "").trim() || "Notebook";
    const notebook: Notebook = {
      page: { id: newImportId(), parentId: null, title: name, markdown: "" },
      rows: [],
    };
    const progress = (bytes: number) =>
      context.onProgress({ done: before + bytes, total, label: `Reading ${name}` });
    progress(0);
    try {
      for await (const note of readEnex(file, { signal: context.signal, onProgress: progress })) {
        if (notebook.rows.length === 0) pages.push(notebook.page);
        const title = note.title.trim() || "Untitled";
        const page: ImportPage = {
          id: titles.idFor(title),
          parentId: notebook.page.id,
          title,
          markdown: "",
        };

        const byHash = new Map<string, string>();
        const embedded = new Set<string>();
        const own: ImportFile[] = [];
        for (const [index, resource] of note.resources.entries()) {
          if (resource.hash && byHash.has(resource.hash)) continue;
          const fileOfNote: ImportFile = {
            id: newImportId(),
            name: fileName(resource, index),
            contentType: resource.mime || contentTypeOfFile(resource.fileName ?? ""),
            pageId: page.id,
            size: resource.size,
            read: resource.read,
          };
          own.push(fileOfNote);
          if (resource.hash) byHash.set(resource.hash, fileOfNote.id);
        }

        let html = "";
        try {
          html = prepareBody(note.content, {
            tasks: note.tasks,
            fileOf(hash) {
              const id = byHash.get(hash) ?? null;
              if (id) embedded.add(id);
              return id;
            },
            pageOf: (label, href) => titles.link(label, { pageId: page.id, href }),
            warn: (message) => warnings.push({ source: title, message }),
          });
          // What the note has but does not show goes after it, as Evernote lists it.
          for (const attachment of own) {
            if (embedded.has(attachment.id)) continue;
            html += `<div data-type="embed" data-target="${importFileRef(attachment.id)}"></div>`;
          }
          page.markdown = context.app.editor.fromHtml(html);
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          warnings.push({
            source: title,
            message: "The text could not be converted and was left out.",
          });
        }

        planFiles.push(...own);
        pages.push(page);
        byId.set(page.id, page);
        const { content: _content, resources: _resources, tasks: _tasks, ...rest } = note;
        notebook.rows.push({ page, note: rest });
        notes++;
      }
    } catch (error) {
      if (!(error instanceof EnexError)) throw error;
      warnings.push({
        source: file.name,
        message: `${error.message} What came before it was imported.`,
      });
    }
    if (notebook.rows.length) collection(notebook);
    before += file.size;
  }

  if (notes === 0) {
    throw new Error(
      warnings[0]
        ? `${warnings[0].source}: ${warnings[0].message.replace(/ What came before.*$/, "")}`
        : "There are no notes in what you picked.",
    );
  }

  let unlinked = 0;
  for (const [id, links] of titles.unresolved()) {
    const link = new RegExp(
      `\\[\\[${escapeRegExp(importLink(id))}(?:\\|((?:[^\\]]|\\](?!\\]))*))?\\]\\]`,
      "g",
    );
    for (const { pageId, href } of links) {
      const page = byId.get(pageId);
      if (!page) continue;
      unlinked++;
      page.markdown = page.markdown.replace(link, (_whole, alias: string | undefined) =>
        alias ? `[${alias}](${href})` : href,
      );
    }
  }
  if (unlinked) {
    warnings.push({
      message:
        unlinked === 1
          ? "1 link to another note still opens Evernote: an export names the note only by the link's text, and no note, or more than one, has that title."
          : `${unlinked} links to other notes still open Evernote: an export names a note only by the link's text, and no note, or more than one, has those titles.`,
    });
  }

  return { rootTitle: "Evernote", pages, files: planFiles, warnings };
}
