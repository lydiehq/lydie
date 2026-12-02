import { join } from "node:path";

import { defineConfig } from "vite";

import { appVite, scopedAppCss } from "../../vite.shared.ts";

const app = appVite();

export default defineConfig({
  ...app,
  root: import.meta.dirname,
  plugins: [...(app.plugins ?? []), scopedAppCss((file) => file.endsWith("/try-page/try.css"))],
  build: { outDir: join(import.meta.dirname, "..", "..", ".e2e", "try"), emptyOutDir: true },
});
