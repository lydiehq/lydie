// Code blocks keep their language. Highlighters write it in a dozen ways, and Defuddle reads only
// some (not GitHub's `highlight-source-js`, nor `brush: js` when it is not a bare class); so the
// language is found here and written as `data-lang`, which Defuddle reads first.

// GitHub names blocks after TextMate scopes (`highlight-source-js`, `highlight-text-html-basic`).
const SCOPES: Record<string, string> = {
  "source-js": "js",
  "source-js-jsx": "jsx",
  "source-jsx": "jsx",
  "source-ts": "ts",
  "source-tsx": "tsx",
  "source-shell": "shell",
  "source-powershell": "powershell",
  "source-batchfile": "batch",
  "source-python": "python",
  "source-ruby": "ruby",
  "source-go": "go",
  "source-rust": "rust",
  "source-c": "c",
  "source-c++": "cpp",
  "source-cpp": "cpp",
  "source-cs": "csharp",
  "source-objc": "objc",
  "source-swift": "swift",
  "source-kotlin": "kotlin",
  "source-java": "java",
  "source-scala": "scala",
  "source-css": "css",
  "source-css-scss": "scss",
  "source-css-less": "less",
  "source-json": "json",
  "source-yaml": "yaml",
  "source-toml": "toml",
  "source-sql": "sql",
  "source-diff": "diff",
  "source-dockerfile": "dockerfile",
  "source-makefile": "makefile",
  "source-lua": "lua",
  "source-elixir": "elixir",
  "source-haskell": "haskell",
  "source-graphql": "graphql",
  "source-nix": "nix",
  "source-zig": "zig",
  "source-dart": "dart",
  "source-r": "r",
  "source-svelte": "svelte",
  "source-vue": "vue",
  "text-html-basic": "html",
  "text-html-php": "php",
  "text-xml": "xml",
  "text-xml-svg": "svg",
  "text-md": "markdown",
  "text-shell-session": "shell",
  "text-tex-latex": "latex",
};

// The wrappers Defuddle treats as a code block (its `codeBlockRules`).
const WRAPPERS =
  '.highlight, .highlight-source, div[class*="language-"], div[class*="prismjs"], .syntaxhighlighter, .wp-block-syntaxhighlighter-code, .wp-block-code, .code-block';

// Names that say "no language" in a class or attribute.
const PLAIN = new Set(["", "text", "plain", "plaintext", "none", "nohighlight", "default", "txt"]);

const ALIASES: Record<string, string> = {
  javascript: "js",
  typescript: "ts",
  "c++": "cpp",
  sh: "shell",
  bash: "bash",
  zsh: "shell",
  console: "shell",
  "shell-session": "shell",
  shellsession: "shell",
  py: "python",
  python3: "python",
  rb: "ruby",
  yml: "yaml",
  md: "markdown",
  golang: "go",
  "objective-c": "objc",
  cs: "csharp",
  "c#": "csharp",
};

function normalise(name: string): string {
  const lower = name.trim().toLowerCase();
  if (PLAIN.has(lower) || !/^[\w#+.-]{1,24}$/.test(lower)) return "";
  return ALIASES[lower] ?? lower;
}

function fromClasses(el: Element): string {
  const tokens = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    const github = /^highlight-((?:source|text)-.+)$/.exec(token);
    if (github?.[1]) {
      const scope = github[1];
      return SCOPES[scope] ?? normalise(scope.replace(/^(?:source|text)-/, "").split("-")[0] ?? "");
    }
    // `brush: js` (SyntaxHighlighter, MDN), as one token or two.
    if (token.startsWith("brush:")) return normalise(token.slice(6) || (tokens[i + 1] ?? ""));
    const prefixed = /^(?:language|lang|highlight|brush|syntax)-(.+)$/.exec(token);
    if (prefixed?.[1] && prefixed[1] !== "source") {
      const name = normalise(prefixed[1]);
      if (name) return name;
    }
  }
  return "";
}

export function languageOf(el: Element): string {
  for (const name of ["data-lang", "data-language", "language", "lang"]) {
    // `lang` is a human language on most elements; only trust it on the code itself.
    if (name === "lang" && el.localName !== "code") continue;
    const value = el.getAttribute(name);
    if (value) return normalise(value);
  }
  return fromClasses(el);
}

// The block's own element, its <code>, then up to three wrappers (`div.highlight-source-js > pre`,
// Rouge's `div.language-ruby > div.highlight > pre`).
export function blockLanguage(pre: Element): string {
  const code = pre.querySelector(":scope > code");
  let found = (code && languageOf(code)) || languageOf(pre);
  let el: Element | null = pre.parentElement;
  for (let depth = 0; !found && el && depth < 3; depth++, el = el.parentElement) {
    if (el.localName === "body") break;
    found = languageOf(el);
  }
  return found;
}

// Code's text, where some sites break lines with <br> (textContent drops those).
export function codeText(node: Node): string {
  const copy = node.cloneNode(true) as ParentNode & Node;
  for (const br of [...copy.querySelectorAll("br")]) br.replaceWith("\n");
  return copy.textContent ?? "";
}

// Code editors (CodeMirror 6 and 5) draw a line per div, which would come out as paragraphs.
function editorsToBlocks(root: ParentNode): void {
  const doc = (root as Node).ownerDocument ?? (root as Document);
  for (const editor of root.querySelectorAll(".cm-editor, .CodeMirror")) {
    if (!(root as Node).contains(editor)) continue;
    const lines = [...editor.querySelectorAll(".cm-line, .CodeMirror-line")];
    if (lines.length === 0) continue;
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    code.textContent = lines.map((line) => line.textContent ?? "").join("\n");
    const content = editor.querySelector(".cm-content");
    const host = editor.parentElement?.closest("[language], [data-language], [data-lang]");
    const language =
      (content && languageOf(content)) || languageOf(editor) || (host ? languageOf(host) : "");
    if (language) code.setAttribute("data-lang", language);
    pre.append(code);
    editor.replaceWith(pre);
  }
}

// For HTML that skips Defuddle (a selection): each block as the editor reads one, a <pre> with a
// <code class="language-x"> holding only the text.
export function normaliseCodeBlocks(root: ParentNode): void {
  editorsToBlocks(root);
  const doc = (root as Node).ownerDocument ?? (root as Document);
  for (const pre of root.querySelectorAll("pre")) {
    const language = blockLanguage(pre);
    const code = doc.createElement("code");
    if (language) code.className = `language-${language}`;
    code.textContent = codeText(pre);
    pre.replaceChildren(code);
    for (const name of [...pre.getAttributeNames()]) pre.removeAttribute(name);
  }
}

export function markCodeLanguages(root: ParentNode): void {
  editorsToBlocks(root);
  for (const pre of root.querySelectorAll("pre")) {
    const language = blockLanguage(pre);
    if (!language) continue;
    pre.setAttribute("data-lang", language);
    // Defuddle may take the block from a highlighter's wrapper instead of the <pre>.
    for (let el = pre.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
      if (el.matches(WRAPPERS) && el.querySelectorAll("pre").length === 1) {
        el.setAttribute("data-lang", language);
      }
    }
  }
}
