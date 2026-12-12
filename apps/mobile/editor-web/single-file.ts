// Puts the build's one script and one stylesheet inside the HTML, with a Content-Security-Policy
// that allows that script (by its hash) and nothing from the network: the page is loaded from a
// file in a WebView and holds people's documents.
import { createHash } from "node:crypto";

import type { Plugin } from "vite";

export function singleFile(): Plugin {
  return {
    name: "lydie:single-file",
    apply: "build",
    enforce: "post",
    // After Vite's own, which finish the script (its dynamic imports) and the page.
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        let html: { source: string | Uint8Array } | undefined;
        const scripts: string[] = [];
        const styles: string[] = [];
        for (const [name, output] of Object.entries(bundle)) {
          if (output.type === "chunk") scripts.push(output.code);
          else if (name.endsWith(".css")) styles.push(String(output.source));
          else if (name.endsWith(".html")) {
            html = output;
            continue;
          } else this.error(`${name} would have to be fetched: the editor must be one file`);
          delete bundle[name];
        }
        const code = scripts[0];
        if (!html || scripts.length !== 1 || code === undefined) {
          this.error(`Expected one script and one page, got ${String(scripts.length)} script(s)`);
        }

        // Neither may end its element early.
        const script = code.replaceAll("</script", "<\\/script").replaceAll("<!--", "\\x3C!--");
        const style = styles.join("\n").replaceAll("</style", "<\\/style");
        const hash = createHash("sha256").update(script).digest("base64");
        const policy = [
          "default-src 'none'",
          `script-src 'sha256-${hash}'`,
          // ProseMirror, KaTeX and floating menus set inline styles.
          "style-src 'unsafe-inline'",
          "font-src data:",
          "img-src data:",
          "base-uri 'none'",
          "form-action 'none'",
        ].join("; ");

        const page = String(html.source)
          .replace(/<script\b[^>]*><\/script>\s*/g, "")
          .replace(/<link\b[^>]*rel="(?:stylesheet|modulepreload)"[^>]*>\s*/g, "");
        // Functions, since `$` means something in a replacement string.
        html.source = page
          .replace(
            /<!--[^]*?-->/,
            () => `<meta http-equiv="Content-Security-Policy" content="${policy}" />`,
          )
          .replace("</head>", () => `<style>${style}</style></head>`)
          .replace("</body>", () => `<script type="module">${script}</script></body>`);
      },
    },
  };
}
