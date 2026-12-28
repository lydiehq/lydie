// MathML as LaTeX, for pages that ship only the rendered MathML (MathJax output, where Defuddle's
// `data-latex` is the formula's bare text: "a2+b2=c2"). Covers what renderers emit; an element it
// does not know contributes its children.

const SYMBOLS: Record<string, string> = {
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  δ: "\\delta",
  ε: "\\varepsilon",
  ϵ: "\\epsilon",
  ζ: "\\zeta",
  η: "\\eta",
  θ: "\\theta",
  ϑ: "\\vartheta",
  ι: "\\iota",
  κ: "\\kappa",
  λ: "\\lambda",
  μ: "\\mu",
  ν: "\\nu",
  ξ: "\\xi",
  π: "\\pi",
  ϖ: "\\varpi",
  ρ: "\\rho",
  ϱ: "\\varrho",
  σ: "\\sigma",
  ς: "\\varsigma",
  τ: "\\tau",
  υ: "\\upsilon",
  φ: "\\varphi",
  ϕ: "\\phi",
  χ: "\\chi",
  ψ: "\\psi",
  ω: "\\omega",
  Γ: "\\Gamma",
  Δ: "\\Delta",
  Θ: "\\Theta",
  Λ: "\\Lambda",
  Ξ: "\\Xi",
  Π: "\\Pi",
  Σ: "\\Sigma",
  Υ: "\\Upsilon",
  Φ: "\\Phi",
  Ψ: "\\Psi",
  Ω: "\\Omega",
  "−": "-",
  "×": "\\times",
  "·": "\\cdot",
  "⋅": "\\cdot",
  "∙": "\\cdot",
  "÷": "\\div",
  "±": "\\pm",
  "∓": "\\mp",
  "≤": "\\le",
  "≥": "\\ge",
  "≦": "\\leqq",
  "≧": "\\geqq",
  "≠": "\\ne",
  "≈": "\\approx",
  "≡": "\\equiv",
  "≅": "\\cong",
  "∼": "\\sim",
  "≃": "\\simeq",
  "∝": "\\propto",
  "≪": "\\ll",
  "≫": "\\gg",
  "∞": "\\infty",
  "∑": "\\sum",
  "∏": "\\prod",
  "∐": "\\coprod",
  "∫": "\\int",
  "∬": "\\iint",
  "∭": "\\iiint",
  "∮": "\\oint",
  "∂": "\\partial",
  "∇": "\\nabla",
  "√": "\\surd",
  "→": "\\to",
  "←": "\\leftarrow",
  "↔": "\\leftrightarrow",
  "⇒": "\\Rightarrow",
  "⇐": "\\Leftarrow",
  "⇔": "\\Leftrightarrow",
  "⟹": "\\implies",
  "⟺": "\\iff",
  "↦": "\\mapsto",
  "↑": "\\uparrow",
  "↓": "\\downarrow",
  "∈": "\\in",
  "∉": "\\notin",
  "∋": "\\ni",
  "⊂": "\\subset",
  "⊃": "\\supset",
  "⊆": "\\subseteq",
  "⊇": "\\supseteq",
  "∪": "\\cup",
  "∩": "\\cap",
  "∖": "\\setminus",
  "∅": "\\emptyset",
  "∀": "\\forall",
  "∃": "\\exists",
  "∄": "\\nexists",
  "¬": "\\neg",
  "∧": "\\land",
  "∨": "\\lor",
  "⊕": "\\oplus",
  "⊗": "\\otimes",
  "⊥": "\\perp",
  "∥": "\\parallel",
  "∠": "\\angle",
  "△": "\\triangle",
  "∘": "\\circ",
  "°": "^\\circ",
  "′": "'",
  "″": "''",
  "‴": "'''",
  "⟨": "\\langle",
  "⟩": "\\rangle",
  "⌊": "\\lfloor",
  "⌋": "\\rfloor",
  "⌈": "\\lceil",
  "⌉": "\\rceil",
  "‖": "\\|",
  "…": "\\ldots",
  "⋯": "\\cdots",
  "⋮": "\\vdots",
  "⋱": "\\ddots",
  ℓ: "\\ell",
  ℏ: "\\hbar",
  ℵ: "\\aleph",
  ℜ: "\\Re",
  ℑ: "\\Im",
  ℘: "\\wp",
  ℂ: "\\mathbb{C}",
  ℍ: "\\mathbb{H}",
  ℕ: "\\mathbb{N}",
  ℙ: "\\mathbb{P}",
  ℚ: "\\mathbb{Q}",
  ℝ: "\\mathbb{R}",
  ℤ: "\\mathbb{Z}",
  ℎ: "h",
  "{": "\\{",
  "}": "\\}",
  "#": "\\#",
  "%": "\\%",
  "&": "\\&",
  _: "\\_",
  $: "\\$",
  "\u00a0": " ",
};

// Unicode's mathematical alphanumerics, 52 letters from each start; the holes are in SYMBOLS.
const ALPHABETS: [number, string][] = [
  [0x1d400, "\\mathbf"],
  [0x1d434, ""],
  [0x1d468, "\\boldsymbol"],
  [0x1d49c, "\\mathcal"],
  [0x1d4d0, "\\mathcal"],
  [0x1d504, "\\mathfrak"],
  [0x1d538, "\\mathbb"],
  [0x1d56c, "\\mathfrak"],
  [0x1d5a0, "\\mathsf"],
  [0x1d5d4, "\\mathsf"],
  [0x1d608, "\\mathsf"],
  [0x1d63c, "\\mathsf"],
  [0x1d670, "\\mathtt"],
];

const FUNCTIONS = new Set(
  "sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim liminf limsup max min sup inf det arg deg dim gcd hom ker Pr".split(
    " ",
  ),
);

const SPACED = new Set(
  "= < > + - − ≤ ≥ ≠ ≈ ≡ ≅ ∼ ≃ ∝ ≪ ≫ → ← ↔ ⇒ ⇐ ⇔ ⟹ ⟺ ↦ ∈ ∉ ⊂ ⊃ ⊆ ⊇ ∪ ∩ × ÷ ± ∓ · ⋅ ∧ ∨ ⊕ ⊗ :=".split(
    " ",
  ),
);

const ACCENTS: Record<string, string> = {
  "^": "\\hat",
  ˆ: "\\hat",
  "\u0302": "\\hat",
  "¯": "\\overline",
  "‾": "\\overline",
  "―": "\\overline",
  _: "\\overline",
  "→": "\\vec",
  "\u20d7": "\\vec",
  "~": "\\tilde",
  "˜": "\\tilde",
  "˙": "\\dot",
  "¨": "\\ddot",
  "⏞": "\\overbrace",
};

const UNDER_ACCENTS: Record<string, string> = {
  _: "\\underline",
  "‾": "\\underline",
  "¯": "\\underline",
  "⏟": "\\underbrace",
};

const BIG_OPERATORS = /^[∑∏∐∫∬∭∮⋃⋂⋁⋀]$|^(lim|max|min|sup|inf|liminf|limsup)$/;

function symbol(char: string): string {
  const mapped = SYMBOLS[char];
  if (mapped !== undefined) return mapped;
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x2061 && code <= 0x2064) return "";
  for (const [start, command] of ALPHABETS) {
    const index = code - start;
    if (index >= 0 && index < 52) {
      const letter = String.fromCharCode(index < 26 ? 65 + index : 97 + index - 26);
      return command ? `${command}{${letter}}` : letter;
    }
  }
  if (code >= 0x1d7ce && code <= 0x1d7d7) return `\\mathbf{${code - 0x1d7ce}}`;
  return char;
}

function symbols(text: string): string {
  let out = "";
  for (const char of text) out = join(out, symbol(char));
  return out;
}

// Concatenates LaTeX, with a space where a command would otherwise swallow the next letter.
function join(a: string, b: string): string {
  if (!a || !b) return a + b;
  const command = /\\[a-zA-Z]+$/.test(a) && /^[a-zA-Z0-9]/.test(b);
  // `\sum_{i}^ng` is valid but reads as one word.
  const script = /[_^][a-zA-Z0-9]$/.test(a) && /^[a-zA-Z0-9\\]/.test(b);
  return command || script ? `${a} ${b}` : a + b;
}

function group(latex: string): string {
  const trimmed = latex.trim();
  if (Array.from(trimmed).length === 1 || /^\\[a-zA-Z]+$/.test(trimmed)) return trimmed;
  return `{${trimmed}}`;
}

type Context = { script: boolean };

function name(el: Element): string {
  return el.localName.toLowerCase();
}

function kids(el: Element): Element[] {
  return Array.from(el.children);
}

function row(elements: Element[], context: Context): string {
  let out = "";
  elements.forEach((child, index) => {
    let piece = convert(child, context);
    if (!context.script && name(child) === "mo") {
      const op = (child.textContent ?? "").trim();
      const previous = elements[index - 1];
      const sign = op === "+" || op === "-" || op === "−" || op === "±";
      const unary =
        sign &&
        (!previous || (name(previous) === "mo" && SPACED.has((previous.textContent ?? "").trim())));
      if (SPACED.has(op) && !unary) piece = ` ${piece} `;
      else if (op === "," && name(elements[index + 1] ?? child) !== "mspace") piece = ", ";
    }
    out = join(out, piece);
  });
  return out;
}

function token(el: Element): string {
  const text = (el.textContent ?? "").trim();
  const variant = el.getAttribute("mathvariant");
  if (text.length > 1 && /^[A-Za-z]+$/.test(text)) {
    if (FUNCTIONS.has(text)) return `\\${text}`;
    if (name(el) === "mi") return `\\operatorname{${text}}`;
  }
  const latex = symbols(text);
  if (variant === "bold" && /^[A-Za-z0-9]+$/.test(text)) return `\\mathbf{${text}}`;
  if (variant === "normal" && name(el) === "mi" && /^[A-Za-z]$/.test(text))
    return `\\mathrm{${text}}`;
  if (variant === "double-struck" && /^[A-Za-z]$/.test(text)) return `\\mathbb{${text}}`;
  return latex;
}

function scripted(base: Element | undefined, context: Context): string {
  if (!base) return "{}";
  const latex = convert(base, context).trim();
  if (!latex) return "{}";
  return /^[a-zA-Z0-9]$|^\\[a-zA-Z]+$|^\\.$|^[()[\]|]$/.test(latex) || name(base) === "mi"
    ? latex
    : `{${latex}}`;
}

function table(el: Element, context: Context, aligned: boolean): string {
  const rows = kids(el)
    .filter((tr) => name(tr) === "mtr" || name(tr) === "mlabeledtr")
    .map((tr) =>
      kids(tr)
        .filter((td) => name(td) === "mtd")
        .map((td) => row(kids(td), context).trim())
        .join(" & "),
    );
  const env = aligned ? "aligned" : "matrix";
  return `\\begin{${env}} ${rows.join(" \\\\ ")} \\end{${env}}`;
}

// A table directly under <math> (through rows and styles only) lines up equations; one inside
// brackets is a matrix.
function isTopLevel(el: Element): boolean {
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const tag = name(parent);
    if (tag === "math") return true;
    if (tag !== "mrow" && tag !== "mstyle" && tag !== "semantics") return false;
    if (tag === "mrow" && parent.children.length > 1) return false;
  }
  return false;
}

function convert(el: Element, context: Context): string {
  const children = kids(el);
  const script = { script: true };
  switch (name(el)) {
    case "mi":
    case "mn":
    case "mo":
      return token(el);
    case "mtext": {
      const text = (el.textContent ?? "").replace(/\s+/g, " ");
      return text.trim() ? `\\text{${text.replace(/[{}\\]/g, "")}}` : " ";
    }
    case "ms":
      return `\\text{"${el.textContent ?? ""}"}`;
    case "mspace": {
      const width = parseFloat(el.getAttribute("width") ?? "0");
      if (width >= 2) return "\\qquad ";
      if (width >= 1) return "\\quad ";
      if (width >= 0.25) return "\\; ";
      if (width > 0) return "\\,";
      return "";
    }
    case "msup":
      return `${scripted(children[0], context)}^${group(row(children.slice(1, 2), script))}`;
    case "msub":
      return `${scripted(children[0], context)}_${group(row(children.slice(1, 2), script))}`;
    case "msubsup":
      return `${scripted(children[0], context)}_${group(row(children.slice(1, 2), script))}^${group(row(children.slice(2, 3), script))}`;
    case "mfrac": {
      const [top = "", bottom = ""] = children.map((child) => convert(child, context).trim());
      if (el.getAttribute("linethickness") === "0") return `{${top} \\atop ${bottom}}`;
      return `\\frac{${top}}{${bottom}}`;
    }
    case "msqrt":
      return `\\sqrt{${row(children, context).trim()}}`;
    case "mroot":
      return `\\sqrt[${children[1] ? convert(children[1], script).trim() : ""}]{${children[0] ? convert(children[0], context).trim() : ""}}`;
    case "mover": {
      const [base, over] = children;
      const mark = (over?.textContent ?? "").trim();
      const accent = ACCENTS[mark];
      const baseLatex = base ? convert(base, context).trim() : "";
      if (accent) return `${accent}{${baseLatex}}`;
      if (BIG_OPERATORS.test((base?.textContent ?? "").trim())) {
        return `${baseLatex}^${group(over ? convert(over, script) : "")}`;
      }
      return `\\overset{${over ? convert(over, script).trim() : ""}}{${baseLatex}}`;
    }
    case "munder": {
      const [base, under] = children;
      const mark = (under?.textContent ?? "").trim();
      const accent = UNDER_ACCENTS[mark];
      const baseLatex = base ? convert(base, context).trim() : "";
      if (accent) return `${accent}{${baseLatex}}`;
      if (BIG_OPERATORS.test((base?.textContent ?? "").trim())) {
        return `${baseLatex}_${group(under ? convert(under, script) : "")}`;
      }
      return `\\underset{${under ? convert(under, script).trim() : ""}}{${baseLatex}}`;
    }
    case "munderover": {
      const [base, under, over] = children;
      const baseLatex = base ? convert(base, context).trim() : "";
      return `${baseLatex}_${group(under ? convert(under, script) : "")}^${group(over ? convert(over, script) : "")}`;
    }
    case "mtable":
      return table(el, context, isTopLevel(el));
    case "mfenced": {
      const open = el.getAttribute("open") ?? "(";
      const close = el.getAttribute("close") ?? ")";
      const separator = (el.getAttribute("separators") ?? ",").trim().charAt(0) || ",";
      const inner = children.map((child) => convert(child, context).trim()).join(`${separator} `);
      return `\\left${symbols(open) || "."}${inner}\\right${symbols(close) || "."}`;
    }
    case "menclose":
      return `\\boxed{${row(children, context).trim()}}`;
    case "mphantom":
      return `\\phantom{${row(children, context).trim()}}`;
    case "semantics":
      return children[0] ? convert(children[0], context) : "";
    case "annotation":
    case "annotation-xml":
    case "mprescripts":
    case "none":
    case "maligngroup":
    case "malignmark":
      return "";
    default:
      return row(children, context);
  }
}

export function mathmlToLatex(math: Element): string {
  return convert(math, { script: false })
    .replace(/ {2,}/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .trim();
}
