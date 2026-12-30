// LaTeX as MathML, for HTML that leaves the app (an exported page): a browser draws it without
// KaTeX's stylesheet or fonts. KaTeX arrives in its own chunk, as for the editor's math.
export async function mathToMathMl(latex: string, display: boolean): Promise<string> {
  const escaped = latex.replace(/[&<>]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;",
  );
  try {
    const { default: katex } = await import("katex");
    // renderToString escapes the source, and `trust` is off, so \href and friends stay text.
    return katex.renderToString(latex, {
      displayMode: display,
      throwOnError: true,
      output: "mathml",
    });
  } catch {
    return escaped;
  }
}
