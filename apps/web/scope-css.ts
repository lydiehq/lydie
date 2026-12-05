// The app's stylesheet for a page that is not the app's. Both are global Tailwind stylesheets with
// the same class names but different theme values (`text-sm`, the gray ramp), so loading the app's
// as it is would restyle the page. This build step rewrites it to apply only to the app:
//
// - the app's box (`APP_ROOT`) and everything in it;
// - whatever the app adds to the body (menus, dialogs, drag images). `src/embed.ts` marks the
//   page's own children of the body (`PAGE_PART`) before the stylesheet loads, so everything else
//   there is the app's.
//
// Rules go in a native `@scope`, which keeps every selector's specificity, so they win and lose
// among themselves exactly as in the app. Browsers without `@scope` skip them (`canEmbed`).
import { atRule } from "postcss";
import type { AtRule, ChildNode, Container, Plugin as PostcssPlugin, Root, Rule } from "postcss";
import type { Plugin } from "vite";

import { APP_ROOT, PAGE_PART } from "./src/embed-marks.ts";

// What stands in for the document's root: theme variables and inherited defaults are set here.
const ROOTS = `:is([${APP_ROOT}], body > :not([${PAGE_PART}]))`;
const SCOPE = `([${APP_ROOT}], body) to ([${PAGE_PART}])`;

const DOCUMENT = /^(:root|:host|html|body)$/;

// The selectors of a rule that mean the document itself, rewritten; the rest stay as they are and
// are scoped.
function splitSelectors(selectors: readonly string[]): { roots: string[]; scoped: string[] } {
  const roots = new Set<string>();
  const scoped: string[] = [];
  for (const selector of selectors) {
    if (DOCUMENT.test(selector)) roots.add(ROOTS);
    else if (selector === ":where(:root)") roots.add(`:where(${ROOTS})`);
    else if (selector === ".dark") {
      // On <html>, where the settings plugin sets it, and on a dark part of the app.
      roots.add(`.dark ${ROOTS}`);
      scoped.push(selector);
    } else scoped.push(selector);
  }
  return { roots: [...roots], scoped };
}

// At-rules whose rules are style rules of the page (not steps of an animation and the like).
const GROUPS = new Set(["layer", "media", "supports", "container"]);

export function scopeAppCss(root: Root): void {
  const visit = (container: Container) => {
    let run: (Rule | AtRule)[] = [];
    // Wraps the rules collected so far in one `@scope`, where they stand.
    const flush = () => {
      const [first] = run;
      if (first) {
        const scope = atRule({ name: "scope", params: SCOPE, nodes: [] });
        first.before(scope);
        scope.append(...run);
      }
      run = [];
    };
    for (const node of [...(container.nodes ?? [])] as ChildNode[]) {
      if (node.type === "rule") {
        const { roots, scoped } = splitSelectors(node.selectors);
        if (roots.length > 0) {
          flush();
          node.before(node.clone({ selectors: roots }));
        }
        if (scoped.length === 0) node.remove();
        else {
          node.selectors = scoped;
          run.push(node);
        }
      } else if (node.type === "atrule" && node.name === "starting-style") {
        // Holds style rules, and only those: goes inside the scope whole.
        run.push(node);
      } else if (node.type === "atrule") {
        flush();
        if (GROUPS.has(node.name) && node.nodes) visit(node);
      }
    }
    flush();
  };
  visit(root);
}

// A Vite plugin that scopes the stylesheet `isAppCss` says is the app's: a file of the page's own
// that imports `@lydie/web/styles.css`, loaded by `mountTemplateTry` (its `stylesheet`).
export function scopedAppCss(isAppCss: (file: string) => boolean): Plugin {
  const scope: PostcssPlugin = {
    postcssPlugin: "lydie-scoped-app-css",
    OnceExit(root) {
      const file = root.source?.input.file?.replace(/\?.*$/, "");
      if (file && isAppCss(file)) scopeAppCss(root);
    },
  };
  return {
    name: "lydie:scoped-app-css",
    config: () => ({ css: { postcss: { plugins: [scope] } } }),
  };
}
