// An image whose address comes from content (a page, a property, a profile, a lookup) must load
// through `useImageUrl` or `loadImageUrl` (@lydie/plugin-api), which send remote images in a cloud
// workspace through the server's image proxy. Code that draws an image without them is listed
// here with the reason its address cannot come from content.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

const DRAWS_IMAGE = /<img\b|\.src\s*=|backgroundImage|background-image|new Image\(/;
const THROUGH_HELPER = /\b(?:useImageUrl|useImageUrlOrPending|loadImageUrl|useCoverUrl)\(/;

const NOT_FROM_CONTENT: Record<string, string> = {
  "packages/ui/src/components/QrCode.tsx": "a data: URL it draws itself",
  "packages/ui/src/identity/Notebook.tsx": "a data: URL it draws itself",
  "packages/ui/src/identity/notebooks.ts": "builds that data: URL; draws nothing",
  "packages/ui/src/identity/NotebookEditor.tsx": "a gradient for the matching band's swatch",
  "packages/plugin-api/src/sources/feeds.ts": "reads <img> out of feed HTML; draws nothing",
  "packages/app/src/shell/tab-drag.ts": "a blank GIF constant",
  "packages/plugin-api/src/databases/OptionList.tsx": "a blank GIF constant",
  "packages/app/src/shell/LayoutView.tsx": "the tab's copy of a colour or gradient cover",
  "plugins/editor-view/src/DocView.tsx":
    "reads a cover's computed gradient for the tab; an image cover is an <img> and gives none",
  "plugins/databases/src/CoverObject.tsx": "draws the URL Card.tsx got from useImageUrl",
  "plugins/changelog/src/ChangelogView.tsx": "the app's own bundled pictures",
  "apps/web/src/OAuthConsentPage.tsx": "the logo URL comes proxied from the server",
};

const SOURCES = [
  "packages/ui/src",
  "packages/plugin-api/src",
  "packages/app/src",
  "packages/editor/src",
  "plugins",
  "apps/web/src",
  "apps/desktop/src",
];

function drawingFiles(): string[] {
  const glob = new Bun.Glob("**/*.{ts,tsx}");
  const found: string[] = [];
  for (const dir of SOURCES) {
    for (const file of glob.scanSync({ cwd: join(ROOT, dir) })) {
      const path = `${dir}/${file.replaceAll("\\", "/")}`;
      if (/(?:\.test\.|\/e2e\/|\/test\/|\/playground\/|node_modules)/.test(path)) continue;
      if (DRAWS_IMAGE.test(readFileSync(join(ROOT, path), "utf8"))) found.push(path);
    }
  }
  return found.sort();
}

test("every image drawn from content goes through the image helper", () => {
  const files = drawingFiles();
  const unchecked = files.filter(
    (path) =>
      !(path in NOT_FROM_CONTENT) && !THROUGH_HELPER.test(readFileSync(join(ROOT, path), "utf8")),
  );
  expect(unchecked).toEqual([]);
  for (const path of Object.keys(NOT_FROM_CONTENT)) expect(files).toContain(path);
});
