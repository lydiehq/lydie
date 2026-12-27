// Builds the extension into dist/, ready for "Load unpacked": the popup, settings and offscreen
// pages (Vite, React, Tailwind), page.js, the reader injected into the clipped tab, and
// background.js, the service worker (connecting to Lydie, the toolbar icon), each as one classic
// script (a script injected from a file cannot be a module). `--watch` rebuilds on change.
import { join } from "node:path";

import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build, defaultClientConditions } from "vite";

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

for (const [entry, file, name] of [
  ["src/page/entry.ts", "page.js", "lydieClipPage"],
  ["src/background.ts", "background.js", "lydieClipBackground"],
] as const) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    // A service worker has no document, which some packages' browser builds reach for.
    ...(file === "background.js"
      ? { resolve: { conditions: ["worker", ...defaultClientConditions] } }
      : {}),
    build: {
      outDir,
      emptyOutDir: false,
      lib: { entry: join(root, entry), formats: ["iife"], name, fileName: () => file },
      watch,
    },
  });
}
