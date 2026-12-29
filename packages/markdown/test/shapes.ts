// Texts that make a Markdown parser do its work over and over: every inline delimiter repeated, alone,
// unclosed, nested and in pairs. Each takes a size and gives a text in proportion to it.
type Shape = [name: string, text: (n: number) => string];

const DELIMITERS = [
  ..."*_~=[]<`$\\&:!()|%^\"'",
  ...["**", "__", "~~", "==", "$$", "%%", "::", "``"],
  ...["![", "[[", "![[", "[^", "[^a]", "[a]", "[]", "]("],
  ...[
    "[a](",
    "[a](b",
    "[a](<",
    '[a](b "',
    "[a](b '",
    "[a](b (",
    "![a](",
    "[a](b)",
    "![a](b)",
    "[a][",
    "[a]: ",
  ],
  ...["<a", "</a", "<a b=", '<a b="', "<a b='", "<!--", "<?", "<!A", "<![CDATA[", "<http://"],
  ...[
    "www.",
    "www.a",
    "http://",
    "http://a",
    "mailto:",
    "a@",
    "a@b.c",
    "&#",
    "&#x",
    "&amp;",
    "\\$",
    "\\`",
  ],
];

const CLOSERS: Record<string, string> = {
  "[": "]",
  "![": "](b)",
  "[[": "]]",
  "![[": "]]",
  "[a](b (": ")",
  "(": ")",
  "<a": ">",
  "<!--": "-->",
};

const PAIRED = [
  "*",
  "**",
  "_",
  "~~",
  "==",
  "$",
  "`",
  "[",
  "![",
  "<",
  "<!--",
  "%%",
  "\\",
  "a@",
  "www.",
];

const repeated = (unit: string) => (n: number) => `x ${unit.repeat(n)}`;

// Runs of 1, 2, 3 ... of a character, about `n` of them in all.
const growing = (char: string) => (n: number) => {
  let text = "x ";
  for (let size = 1; text.length < n; size++) text += `${char.repeat(size)} `;
  return text;
};

function shapes(): Shape[] {
  const out: Shape[] = [];
  const add = (unit: string) => out.push([JSON.stringify(unit), repeated(unit)]);
  for (const d of DELIMITERS) {
    for (const unit of [d, `${d}a `, `a${d}`, `a${d} `, `${d} `, `${d}a${d} `, `${d}\n`]) add(unit);
    const close = CLOSERS[d] ?? d;
    out.push([`${d}ⁿ a ${close}ⁿ`, (n) => `x ${d.repeat(n)}a${close.repeat(n)}`]);
    out.push([`(${d}a )ⁿ( a${close})ⁿ`, (n) => `x ${`${d}a `.repeat(n)}${` a${close}`.repeat(n)}`]);
    // One that is open while many others are looked at, and one at the end.
    out.push([`${d} (a* )ⁿ`, (n) => `x ${d}${"a* ".repeat(n)}`]);
    out.push([`[ (${d}a )ⁿ`, (n) => `x [ ${`${d}a `.repeat(n)}`]);
    out.push([`![^ (${d}a] )ⁿ`, (n) => `x ![^ ${`${d}a] `.repeat(n)}`]);
  }
  for (const a of PAIRED) for (const b of PAIRED) if (a !== b) add(`${a}a${b} `);
  for (const char of "`$~=*_%[") out.push([`${char} in growing runs`, growing(char)]);
  out.push(["` in shrinking runs", (n) => growing("`")(n).split(" ").reverse().join(" ")]);
  for (const char of ".!:&;)]_~\"'?")
    out.push([`http://a${char}ⁿb`, (n) => `x http://a${char.repeat(n)}b www.a${char.repeat(n)}b`]);
  // From the tests of cmark and commonmark.js.
  for (const unit of [
    "a**b c* ",
    "*a **a ",
    "a***b**c* ",
    "**x [a*b**c*](d)",
    "[ (](",
    "![[]()",
    "$1 a$1",
    "a $b$1 ",
    "\\\\$a ",
    "*$a*",
    "`a``b ",
    "\u0000",
    "\t",
    "é",
    "[a](\\",
    "==a* ~~b_ ",
  ])
    add(unit);
  return out;
}

export const SHAPES = shapes();

// One of each kind that takes micromark's own constructs, or once took ours, the square of its length
// or nearly.
export const FEW = new Set([
  '"a*"',
  '"a** "',
  '"*a_ "',
  '"a**b c* "',
  '"a~~"',
  '"a=="',
  "*ⁿ a *ⁿ",
  "(~~a )ⁿ( a~~)ⁿ",
  "(==a )ⁿ( a==)ⁿ",
  "[ⁿ a ]ⁿ",
  '"]"',
  "![^ (`a] )ⁿ",
  '"[a](b ("',
  '"<!--"',
  '"<?a "',
  '"<!A"',
  '"<![CDATA["',
  '"$a "',
  '"$1 a$1"',
  "[ (a@a )ⁿ",
  "http://a.ⁿb",
  '"=\\n"',
  "` in growing runs",
]);

// Images in images in images: mdast-util-from-markdown reads each one's label whole. That is native
// code, and 1,000 deep takes a third of a second without a JIT.
export const NOT_LINEAR = new Set(["![ⁿ a ](b)ⁿ", "(![a )ⁿ( a](b))ⁿ"]);

// With definitions in the text each `]` may end a reference.
export const DEFINED = "\n\n[a]: b\n\n[^a]: note\n";
