// Builds the extension into dist/, ready for "Load unpacked": the popup, settings and offscreen
// pages (Vite, React, Tailwind), background.js (the service worker) and page.js, the reader
// injected into the clipped tab, as one classic script (a script injected from a file cannot be a
// module). `--watch` rebuilds on change.
import { join } from "node:path";

import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build } from "vite";

const root = join(import.meta.dir, "..");
const outDir = join(root, "dist");
const watch = process.argv.includes("--watch") ? {} : null;

await build({
  root,
  base: "./",
  configFile: false,
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  build: {
    outDir,
    emptyOutDir: true,
    // Extension pages may not load code from anywhere else; keep each page's code in files.
    modulePreload: { polyfill: false },
    // Loaded from disk, not the network: one large chunk costs nothing.
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        popup: join(root, "popup.html"),
        options: join(root, "options.html"),
        offscreen: join(root, "offscreen.html"),
      },
    },
    watch,
  },
});

await build({
  root,
  configFile: false,
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    lib: {
      entry: join(root, "src/page/entry.ts"),
      formats: ["iife"],
      name: "lydieClipPage",
      fileName: () => "page.js",
    },
    watch,
  },
});

await build({
  root,
  configFile: false,
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: false,
    lib: {
      entry: join(root, "src/background.ts"),
      formats: ["es"],
      fileName: () => "background.js",
    },
    watch,
  },
});
