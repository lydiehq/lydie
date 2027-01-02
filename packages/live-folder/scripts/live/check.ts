import { readContent } from "@lydie/bridge-fs";
import { fileNameFor } from "@lydie/contract";

import type { Computer } from "./computer.ts";
import { readCloud } from "./core.ts";
import type { CloudPage } from "./core.ts";
import type { World } from "./world.ts";

export type Token = {
  text: string;
  // The block it was written in, by a word of it; null: a paragraph of its own.
  marker: string | null;
  // In a row's property.
  isValue?: boolean;
  by: string;
};

export type Written = {
  tokens: Token[];
  // Written in a page the person could only view, with the page: never the server's.
  forbidden: { token: string; id: string }[];
  // Titles of files made, of which there has to be one page each.
  made: string[];
  // What only a file held that was then deleted.
  deleted: Set<string>;
  // Values that a later one took the place of.
  replaced: Set<string>;
};

export const newWritten = (): Written => ({
  tokens: [],
  forbidden: [],
  made: [],
  deleted: new Set(),
  replaced: new Set(),
});

const isCopy = (title: string) => title.includes(".conflict-");
const holds = (text: string, token: string) => new RegExp(`\\b${token}\\b`).test(text);
const stable = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

// What is not as it has to be once everything has settled.
export async function check(world: World, written: Written): Promise<string[]> {
  const problems: string[] = [];
  const cloud = await world.cloud();
  const forBob = await readCloud(world.bob, world.workspaceId);
  const folders = world.computers.map((c) => ({ c, files: c.files() }));
  const live: string[] = [];
  for (const { c, files } of folders) {
    const pages = c.user === world.bob ? forBob : cloud;
    problems.push(...checkFolder(world, c, files, pages));
    for (const [path, text] of files) live.push(`${path}\n${text}`);
  }
  // The folders of one person are the same to the byte.
  const [a, b] = folders;
  if (a && b && a.c.user === b.c.user) {
    const local = (c: Computer) => new Set(c.copies.map((copy) => copy.path));
    for (const path of new Set([...a.files.keys(), ...b.files.keys()])) {
      if (path.startsWith(".trash/") || local(a.c).has(path) || local(b.c).has(path)) continue;
      const [x, y] = [a.files.get(path), b.files.get(path)];
      if (x !== y)
        problems.push(
          `${path}: a ${JSON.stringify(x)?.slice(0, 300)}, b ${JSON.stringify(y)?.slice(0, 300)}`,
        );
    }
  }

  const all = [...cloud.values()];
  for (const { text, marker, isValue, by } of written.tokens) {
    if (written.deleted.has(text) || written.replaced.has(text)) continue;
    const inPages = all.filter(
      (p) => holds(p.markdown, text) || holds(JSON.stringify(p.properties), text),
    );
    if (!inPages.length && !live.some((file) => holds(file, text))) {
      problems.push(`lost ${text}, written by ${by}`);
      continue;
    }
    const own = inPages.filter((p) => !isCopy(p.title));
    if (own.length > 1) problems.push(`${text} is in ${own.map((p) => p.title).join(", ")}`);
    if (isValue) continue;
    for (const page of inPages) {
      const lines = page.markdown.split("\n").filter((line) => holds(line, text));
      if (lines.length > 1) problems.push(`${text} is ${lines.length} times in ${page.title}`);
      const isRight =
        marker === null ? lines[0]?.trim() === `${text} added` : holds(lines[0] ?? "", marker);
      if (lines.length && !isRight) {
        problems.push(`${text} is in the wrong block of ${page.title}: ${lines[0]}`);
      }
    }
  }
  for (const { token, id } of written.forbidden) {
    if (holds(cloud.get(id)?.markdown ?? "", token)) {
      problems.push(`${token} reached a page Bob may only view`);
    }
  }
  for (const title of written.made) {
    const made = all.filter((p) => p.title === title);
    if (made.length > 1) problems.push(`${made.length} pages are called ${title}`);
  }
  for (const c of world.computers) {
    for (const error of c.errors) problems.push(`${c.name} said: ${error.slice(0, 400)}`);
  }
  return problems;
}

function checkFolder(
  world: World,
  computer: Computer,
  files: Map<string, string>,
  pages: Map<string, CloudPage>,
): string[] {
  const problems: string[] = [];
  const { name } = computer;
  const paths = computer.paths(files);
  const copies = new Set(computer.copies.map((copy) => copy.path));
  const databases = new Set([...files.keys()].filter((p) => p.endsWith(".base")).map(folderOf));
  const live = [...pages.values()].filter((p) => !p.deletedAt);
  const isLive = new Set(live.map((p) => p.id));
  for (const page of live) {
    const path = paths.get(page.id);
    const isBare = page.markdown === "" && Object.keys(page.properties).length === 0;
    if (path === undefined) {
      if (!isBare) problems.push(`${name} has no file for ${page.title} (${page.id})`);
      continue;
    }
    const content = readContent(files.get(path)!);
    if (content.body !== page.markdown) {
      problems.push(
        `${name}: ${path} is ${JSON.stringify(content.body.slice(0, 400))}, the page ${JSON.stringify(page.markdown.slice(0, 400))}`,
      );
    }
    const parent = page.parentId && isLive.has(page.parentId) ? page.parentId : null;
    if (stable(asWritten(content.properties, page.properties, paths)) !== stable(page.properties)) {
      problems.push(
        `${name}: ${path} has ${stable(content.properties)}, the page ${stable(page.properties)}`,
      );
    }
    const at = folderOf(path);
    const wantedAt = parent === null ? "" : (paths.get(parent)?.slice(0, -3) ?? null);
    if (wantedAt === null ? !databases.has(at) : at !== wantedAt) {
      problems.push(`${name}: ${path} is not in ${wantedAt}`);
    }
    const file = path.slice(at ? at.length + 1 : 0, -3);
    const title = fileNameFor(page.title);
    if (file !== title && !(file.startsWith(title) && /^ \d+$/.test(file.slice(title.length)))) {
      problems.push(`${name}: ${path} is called ${page.title}`);
    }
  }
  for (const [id, path] of paths) {
    if (!isLive.has(id) && !copies.has(path)) problems.push(`${name}: ${path} is no page (${id})`);
  }
  for (const path of files.keys()) {
    if (!path.endsWith(".md") || path.startsWith(".trash/") || copies.has(path)) continue;
    if (![...paths.values()].includes(path)) problems.push(`${name}: ${path} has no id`);
  }
  return problems;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;

// A file's properties with the links that say where a page is by now as the ids the page has for them.
function asWritten(
  properties: Record<string, unknown>,
  ids: Record<string, unknown>,
  paths: Map<string, string>,
): Record<string, unknown> {
  const out = { ...properties };
  for (const [key, wanted] of Object.entries(ids)) {
    const links = properties[key];
    if (!Array.isArray(wanted) || !Array.isArray(links)) continue;
    out[key] = links.map((link: unknown, i) => {
      const id: unknown = wanted[i];
      if (typeof id !== "string" || !UUID.test(id)) return link;
      const at = paths.get(id);
      // One this person may not read has no file to name.
      return at === undefined ? id : link === `[[${at.slice(0, -3)}]]` ? id : link;
    });
  }
  return out;
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
