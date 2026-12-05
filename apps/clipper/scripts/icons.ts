// Draws the extension's icons into public/icons/ (committed): `bun scripts/icons.ts`.
//   icon-N.png        the Lydie icon, as apps/web/public/favicon.svg, for the extensions page
//   mark-black-N.png  the bare mark for the toolbar, and mark-white-N.png for a dark one
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MARK_PATH } from "@lydie/ui";
import { chromium } from "playwright";

const root = join(import.meta.dir, "..");
const out = join(root, "public/icons");

const lydieIcon = readFileSync(join(root, "../web/public/favicon.svg"), "utf8");
// A hair smaller than the box, so the circle's edge is not clipped by the pixel grid.
const mark = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="${fill}" transform="translate(3 3) scale(0.94)" d="${MARK_PATH}"/></svg>`;

const ICONS: { name: string; svg: string; sizes: number[] }[] = [
  { name: "icon", svg: lydieIcon, sizes: [16, 32, 48, 128] },
  { name: "mark-black", svg: mark("#000"), sizes: [16, 32] },
  { name: "mark-white", svg: mark("#fff"), sizes: [16, 32] },
];

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
for (const { name, svg, sizes } of ICONS) {
  for (const size of sizes) {
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    const png = await page.locator("svg").screenshot({ omitBackground: true });
    writeFileSync(join(out, `${name}-${size}.png`), png);
  }
}
await browser.close();
