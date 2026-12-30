import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

import { singleFile } from "./single-file.ts";

// Keep Vite's cache in the install root's node_modules, as apps/web does.
const installedNodeModules = dirname(
  dirname(createRequire(import.meta.url).resolve("vite/package.json")),
);

// Modules of @lydie/editor the phone does without or loads its own way. It imports the first two
// lazily, which costs nothing where chunks are fetched; in one file they would be dead weight, and
// the drag handle (a hover control) brings all of Yjs.
function phoneModules(): Plugin {
  const absent = join(import.meta.dirname, "src", "absent.ts");
  return {
    name: "lydie:phone-modules",
    enforce: "pre",
    resolveId(source, importer) {
      const from = importer?.replaceAll("\\", "/") ?? "";
      if (!from.includes("/packages/editor/src/")) return null;
      if (source === "@tiptap/extension-drag-handle-react") return absent;
      if (source === "./collaboration") return absent;
      if (source === "./katex") return join(import.meta.dirname, "src", "katex.ts");
      return null;
    },
    // KaTeX offers each font in three formats; every WebView takes the first.
    transform(code, id) {
      if (!id.includes("katex.min.css")) return null;
      return code.replaceAll(/,url\([^)]*\) format\("(?:woff|truetype)"\)/g, "");
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: join(installedNodeModules, ".vite", "mobile-editor"),
  plugins: [
    phoneModules(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    singleFile(),
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // iOS 16.4 is Expo's oldest; Android's WebView updates with Chrome.
    target: ["safari16.4", "chrome111"],
    assetsInlineLimit: () => true,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: join(import.meta.dirname, "editor.html"),
      output: { codeSplitting: false },
    },
  },
});
