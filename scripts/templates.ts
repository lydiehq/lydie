// Reads every workspace template (`client/templates/<slug>/`) into the bundles the contract carries
// (`@lydie/contract`'s `src/templates.ts` says what a template is):
//
//   client/templates/<slug>/template.json   { "description": "…" }
//   client/templates/<slug>/content/        the pages, in the folder format: one top page, with
//                                           everything else under it
//
// The folder is opened through the file bridge, in memory, so it reads exactly as a folder opened in
// the app does (titles from file names, frontmatter, `.base` collections, relations, `.lydie/`).
//
//   bun client/scripts/templates.ts           writes packages/contract/generated/template*.ts
//   bun client/scripts/templates.ts --check   fails when they are out of date (templates.test.ts too)
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { openVault } from "@lydie/bridge-fs";
import { memoryVaultFiles } from "@lydie/bridge-fs/memory";
import type {
  DefinitionInput,
  TemplateBundle,
  TemplateDatabase,
  TemplatePage,
  TemplateSummary,
} from "@lydie/contract";

const CLIENT = join(import.meta.dir, "..");
export const TEMPLATES_DIR = join(CLIENT, "templates");
const GENERATED = join(CLIENT, "packages", "contract", "generated");
export const CATALOG_FILE = join(GENERATED, "template-catalog.ts");
export const BUNDLES_FILE = join(GENERATED, "templates.ts");

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Meta = { description: string };

function readMeta(dir: string, slug: string): Meta {
  const raw = JSON.parse(readFileSync(join(dir, "template.json"), "utf8")) as Partial<Meta>;
  if (typeof raw.description !== "string" || !raw.description.trim()) {
    throw new Error(`${slug}/template.json needs a description`);
  }
  return { description: raw.description.trim() };
}

// Every file under `dir`, by vault path, as text (templates hold no binary files yet).
function readFolder(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name !== ".DS_Store") {
        out[relative(dir, path).split("\\").join("/")] = readFileSync(path, "utf8");
      }
    }
  };
  walk(dir);
  return out;
}

export async function readTemplate(slug: string): Promise<TemplateBundle> {
  if (!SLUG.test(slug)) throw new Error(`"${slug}" is not a template slug (a-z, 0-9 and -)`);
  const dir = join(TEMPLATES_DIR, slug);
  const meta = readMeta(dir, slug);
  const files = memoryVaultFiles(readFolder(join(dir, "content")));
  const dataDir = mkdtempSync(join(tmpdir(), "lydie-template-"));
  const vault = await openVault({ folder: `template:${slug}`, files, dataDir, watch: false });
  try {
    const { ops } = vault.runtime;
    const workspaceId = vault.workspaceId;
    const { entries } = await ops.doc.listTree({ workspaceId });
    const top = entries.filter((e) => e.parentId === null);
    if (top.length !== 1) {
      throw new Error(
        `${slug}/content must hold one top page with everything under it; it has ${top.map((e) => e.title).join(", ") || "none"}`,
      );
    }
    const root = top[0]!;
    const pages: TemplatePage[] = [];
    for (const entry of entries) {
      const { document, body } = await ops.doc.get({ id: entry.id, includeBody: true });
      pages.push({
        id: document.id,
        parentId: document.parentId,
        title: document.title,
        properties: document.properties,
        markdown: body?.markdown ?? "",
      });
    }
    const databases: TemplateDatabase[] = [];
    const { databases: listed } = await ops.database.list({ workspaceId });
    const order = new Map(pages.map((p, i) => [p.id, i]));
    for (const { id } of [...listed].sort((a, b) => order.get(a.id)! - order.get(b.id)!)) {
      const def = await ops.database.get({ id });
      const definition: DefinitionInput = {
        config: def.database.config,
        properties: def.properties.map(({ id, name, type, key, config }) => ({
          id,
          name,
          type,
          key,
          config,
        })),
        views: def.views.map(({ id, name, type, config }) => ({ id, name, type, config })),
      };
      databases.push({ id, definition });
    }
    const icon = root.properties.icon;
    return {
      slug,
      title: root.title,
      description: meta.description,
      icon: typeof icon === "string" && icon ? icon : null,
      pageCount: pages.length,
      rootId: root.id,
      pages,
      databases,
    };
  } finally {
    await vault.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

export function templateSlugs(): string[] {
  if (!existsSync(TEMPLATES_DIR)) return [];
  return readdirSync(TEMPLATES_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function format(path: string, text: string): string {
  const result = spawnSync(process.execPath, ["fmt", `--stdin-filepath=${path}`], {
    input: text,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`bun fmt failed for ${path}: ${result.stderr}`);
  return result.stdout;
}

const HEADER =
  "// Generated by client/scripts/templates.ts from client/templates/. Do not edit: run\n" +
  "// `bun client/scripts/templates.ts`.\n";

// The generated files' contents, by path.
export async function generateTemplates(): Promise<Map<string, string>> {
  const bundles: TemplateBundle[] = [];
  for (const slug of templateSlugs()) bundles.push(await readTemplate(slug));
  if (bundles.length === 0) throw new Error("There are no templates in client/templates");
  const catalog: TemplateSummary[] = bundles.map(
    ({ slug, title, description, icon, pageCount }) => ({
      slug,
      title,
      description,
      icon,
      pageCount,
    }),
  );
  const byslug = Object.fromEntries(bundles.map((b) => [b.slug, b]));
  return new Map([
    [
      CATALOG_FILE,
      format(
        CATALOG_FILE,
        `${HEADER}\nexport const TEMPLATE_CATALOG = ${JSON.stringify(catalog, null, 2)} as const;\n`,
      ),
    ],
    [
      BUNDLES_FILE,
      format(
        BUNDLES_FILE,
        `${HEADER}import type { TemplateBundle } from "../src/templates.ts";\n\n` +
          `export const TEMPLATE_BUNDLES: Record<string, TemplateBundle> = ${JSON.stringify(byslug, null, 2)};\n`,
      ),
    ],
  ]);
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const drifted: string[] = [];
  for (const [path, text] of await generateTemplates()) {
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (current === text) continue;
    if (check) drifted.push(relative(CLIENT, path));
    else {
      writeFileSync(path, text);
      console.log(`wrote ${relative(CLIENT, path)}`);
    }
  }
  if (drifted.length > 0) {
    console.error(
      `Out of date: ${drifted.join(", ")}. Run \`bun client/scripts/templates.ts\` and commit the result.`,
    );
    process.exit(1);
  }
  if (check) console.log("templates are up to date");
}
