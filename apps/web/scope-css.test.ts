import { describe, expect, it } from "bun:test";

import postcss from "postcss";

import { scopeAppCss } from "./scope-css.ts";

const ROOTS = ":is([data-lydie-app], body > :not([data-lydie-page]))";
const SCOPE = "@scope ([data-lydie-app], body) to ([data-lydie-page])";

function scoped(css: string): string {
  const root = postcss.parse(css);
  scopeAppCss(root);
  return root.toString().replace(/\s+/g, " ").trim();
}

describe("scopeAppCss", () => {
  it("puts style rules in a scope, inside their layers and conditions", () => {
    const out = scoped(
      "@layer utilities { .a { top: 0 } .b { top: 1px } @media print { .c { top: 2px } } }",
    );
    expect(out).toContain(`@layer utilities { ${SCOPE} {`);
    expect(out).toContain(`@media print { ${SCOPE} {`);
    // One scope for the rules that stand together.
    expect(out.split("@scope")).toHaveLength(3);
  });

  it("gives the document's rules to the app's box and what it adds to the body", () => {
    expect(scoped(":root, :host { --x: 1 }")).toBe(`${ROOTS} { --x: 1 }`);
    expect(scoped(":where(:root) { --x: 1 }")).toBe(`:where(${ROOTS}) { --x: 1 }`);
    expect(scoped("body { top: 0 }")).not.toContain("@scope");
  });

  it("reads the dark theme from the document, and keeps dark parts of the app", () => {
    const out = scoped(".dark { --x: 2 }");
    expect(out).toContain(`.dark ${ROOTS} { --x: 2 }`);
    expect(out).toMatch(/@scope .* \{ \.dark \{ --x: 2 \}/);
  });

  it("scopes starting styles, and leaves animations, fonts and properties alone", () => {
    const start = scoped("@starting-style { .a { opacity: 0 } }");
    expect(start).toStartWith(SCOPE);
    for (const css of [
      "@keyframes k { from { opacity: 0 } to { opacity: 1 } }",
      '@font-face { font-family: "X" }',
      '@property --p { syntax: "*"; inherits: false }',
    ]) {
      expect(scoped(css)).toBe(css);
    }
  });
});
