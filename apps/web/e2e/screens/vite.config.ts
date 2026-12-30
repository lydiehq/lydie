import { join } from "node:path";

import { defineConfig } from "vite";

import { appVite } from "../../vite.shared.ts";

const web = join(import.meta.dirname, "..", "..");

export default defineConfig({
  ...appVite(),
  root: import.meta.dirname,
  publicDir: join(web, "public"),
  build: { outDir: join(web, ".e2e", "screens"), emptyOutDir: true },
});
