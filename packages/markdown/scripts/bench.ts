// Performance numbers: bun scripts/bench.ts
//   - the seed's 2,000-block document (what the app opens in benchmarks): first and warm parse,
//     serialize, no-op save
//   - the app's save path on it: editor JSON in, save, then the index's extract of the saved text;
//     a session of saves with the last save as the original and with the opened text (stale), and
//     with the original as a string (a folder session, `toMarkdown(string)`)
//   - the collab server's store: a 2,000-block page with links and inline code from a
//     Y.Doc, the previous Markdown as a string, the document as JSON, one edit per store; verified
//     only where it changed and, for comparison, in full
//   - a letter saved in a page that is one long list, one table, or has a definition, each against a budget (exits 1 over it)
//   - parse + no-op save for every file of the Obsidian help vault (if downloaded)
//   - a ~5k-line file: parse, no-op save, one-block edit save, extract, reconcile
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { Fragment, Node, Schema } from "prosemirror-model";

import { longMarkdown } from "../../../scripts/seed/text.ts";
import { extract, parse, reconcile, save, saveChanges, schema, serialize } from "../src/index";
import type { BlockReplacement } from "../src/index";
import { clearParseCache } from "../src/parse";
import { saveVerifiedInFull } from "../src/save";

const root = join(dirname(new URL(import.meta.url).pathname), "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".md")) out.push(p);
  }
  return out;
}

function time<T>(label: string, fn: () => T, runs = 1): T {
  let result!: T;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) {
    clearParseCache();
    result = fn();
  }
  const ms = (performance.now() - t0) / runs;
  console.log(`${label.padEnd(48)} ${ms.toFixed(1).padStart(8)} ms`);
  return result;
}

// Median of `runs` after one warm-up. `setup` runs untimed before each run; without one, the parse
// cache is cleared.
function median(label: string, fn: () => unknown, runs = 15, setup = clearParseCache) {
  setup();
  fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    setup();
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  console.log(`${label.padEnd(48)} ${times[runs >> 1]!.toFixed(1).padStart(8)} ms`);
}

const seedDoc = longMarkdown(2000);
console.log(`seed document: 2000 blocks, ${(seedDoc.length / 1e3).toFixed(0)} KB`);
const seedParse = time("first parse (cold)", () => parse(seedDoc));
median("parse", () => parse(seedDoc));
median("serialize", () => serialize(seedParse.doc, seedParse.properties));
median("no-op save", () => save({ original: seedParse, doc: seedParse.doc }));
console.log();

// The app's save path: the editor hands over JSON (with its own attributes), the save's output is
// extracted for the index, and the next save starts from that output.
type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };
const seedJson = seedParse.doc.toJSON() as Json;
seedJson.content!.forEach((block, i) => (block.attrs = { ...block.attrs, id: `block-${i}` }));
const paragraphs = seedJson.content!.flatMap((b, i) => (b.type === "paragraph" ? [i] : []));
// The editor's document after typing `n` characters, spread over different paragraphs.
function typed(n: number): Json {
  const doc = structuredClone(seedJson);
  for (let k = 0; k < n; k++) {
    const block = doc.content![paragraphs[(k * 37) % paragraphs.length]!]!;
    block.content![0]!.text += "x";
  }
  return doc;
}
const edit1 = typed(1);
median("app: save editor JSON (one edit)", () => save({ original: seedParse, doc: edit1 }));
const saved = save({ original: seedParse, doc: edit1 });
median(
  "app: extract of a text parsed before",
  () => extract(saved.source),
  15,
  () => {},
);
median("app: extract of the saved text (cold)", () => extract(saved.source));
median("app: save + extract", () => extract(save({ original: seedParse, doc: edit1 }).source));
// The opened text's tree is still in the parse cache, as it is while a document is open: the
// save carries its links and the extract parses nothing.
median(
  "app: save + extract (opened text cached)",
  () => extract(save({ original: seedParse, doc: edit1 }).source),
  15,
  () => {
    clearParseCache();
    parse(seedDoc);
  },
);
// 20 saves, each a few more characters typed; per save.
const SESSION = 20;
const docs = Array.from({ length: SESSION }, (_, k) => typed(k + 1));
function session(
  next: (result: ReturnType<typeof save>) => Parameters<typeof save>[0]["original"],
) {
  let original: Parameters<typeof save>[0]["original"] = seedParse;
  for (const doc of docs) {
    const result = save({ original, doc });
    extract(result.source);
    original = next(result);
  }
}
median(`app: session, ${SESSION} saves (last save as original)`, () => session((r) => r.parse), 5);
median(
  `app: session, ${SESSION} saves (opened text as original)`,
  () => session(() => seedParse),
  5,
);
median(`app: session, ${SESSION} saves (original as string)`, () => session((r) => r.source), 5);
// The phone: its native editor runs in another JavaScript context, so a save gets text. Today
// the whole document as JSON; with Plume's `changes()`, only the replaced top-level blocks.
const wholeTexts = docs.map((doc) => JSON.stringify(doc));
const changeTexts = docs.map((doc, k) => {
  const at = paragraphs[(k * 37) % paragraphs.length]!;
  return JSON.stringify([{ from: at, to: at + 1, nodes: [doc.content![at]] }]);
});
median(
  `phone: ${SESSION} saves, whole document JSON`,
  () => {
    let original = seedParse;
    for (const text of wholeTexts)
      original = save({ original, doc: JSON.parse(text) as Json }).parse;
  },
  5,
  () => {},
);
median(
  `phone: ${SESSION} saves, changed blocks only`,
  () => {
    let original = seedParse;
    let doc = seedParse.doc;
    for (const text of changeTexts) {
      const result = saveChanges({
        original,
        doc,
        replacements: JSON.parse(text) as BlockReplacement[],
      });
      original = result.parse;
      doc = result.doc;
    }
  },
  5,
  () => {},
);
console.log(
  `phone: JSON per save, whole ${(wholeTexts[0]!.length / 1e3).toFixed(0)} KB, changes ${changeTexts[0]!.length} B`,
);
// The editor's own nodes, which share the blocks an edit left alone: only those convert again.
const editorSchema = new Schema(schema.spec);
const opened = Node.fromJSON(editorSchema, seedJson);
const editorDocs = docs.map((doc, k) => {
  const at = paragraphs[(k * 37) % paragraphs.length]!;
  return opened.copy(
    opened.content.replaceChild(at, Node.fromJSON(editorSchema, doc.content![at]!)),
  );
});
median(
  `app: session, ${SESSION} saves (the editor's nodes)`,
  () => {
    let original: Parameters<typeof save>[0]["original"] = seedParse;
    for (const doc of editorDocs) {
      const result = save({ original, doc });
      extract(result.source);
      original = result.parse;
    }
  },
  5,
);
console.log(`  (session times are for all ${SESSION} saves, each with its extract)`);
// A note with frontmatter: the database stores (and the index extracts) the body without it.
const withFrontmatter = parse(`---\ntitle: Long document\ntags: [bench]\n---\n${seedDoc}`);
const bodyOf = (source: string) => source.slice(parse(source).body.from);
median(
  "app: save + extract of the body (frontmatter)",
  () => extract(bodyOf(save({ original: withFrontmatter, doc: edit1 }).source)),
  15,
  () => {
    clearParseCache();
    parse(withFrontmatter.source);
  },
);
console.log();

// What collab stores (its store.bench page): links switch on the literal-autolink constructs,
// so a full parse of it takes about twice the seed's.
function collabPage(blocks: number): string {
  const out: string[] = [];
  for (let i = 0; i < blocks; i++) {
    if (i % 4 === 0) out.push(`## Section ${i}`);
    else if (i % 4 === 1) out.push(`- item ${i} with \`code\`\n- item ${i}b`);
    else
      out.push(
        `Paragraph ${i} with **bold**, *italic* and a [link](https://lydie.co/${i}). Lorem ipsum ` +
          `dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt.`,
      );
  }
  return `${out.join("\n\n")}\n`;
}
const collab = collabPage(2000);
const collabJson = parse(collab).doc.toJSON() as Json;
// A Y.Doc's document as the codec hands it over: JSON, a paragraph's text edited at the front.
function stored(n: number): Json {
  const doc = structuredClone(collabJson);
  const block = doc.content![2 + 4 * (n % 400)]!;
  block.content![0]!.text = `x${block.content![0]!.text}`;
  return doc;
}
console.log(`collab page: 2000 blocks, ${(collab.length / 1e3).toFixed(0)} KB`);
median("collab: parse (cold)", () => parse(collab));
const collabEdit = stored(0);
const collabSaved = save({ original: collab, doc: collabEdit }).source;
median(
  "collab: store, previous as string",
  () => save({ original: collab, doc: collabEdit }),
  15,
  () => {
    clearParseCache();
    parse(collab);
  },
);
median(
  "collab: store, verified in full",
  () => saveVerifiedInFull({ original: collab, doc: collabEdit }),
  15,
  () => {
    clearParseCache();
    parse(collab);
  },
);
median(
  "collab: next store onto that output",
  () => save({ original: collabSaved, doc: stored(1) }),
  15,
  () => {
    clearParseCache();
    save({ original: collab, doc: collabEdit });
  },
);
console.log();

// A page of paragraphs says nothing of these: each was saved whole for one letter. 1,000 lines each.
const LINES = Array.from(
  { length: 1000 },
  (_, i) => `${i} The quick brown fox jumps over the dog.`,
);
const paged = LINES.join("\n\n");
const SHAPES: Record<string, [source: string, budget: number]> = {
  paragraphs: [`${paged}\n`, 15],
  "one list": [`${LINES.map((line) => `- ${line}`).join("\n")}\n`, 25],
  "one task list": [`${LINES.map((line) => `- [ ] ${line}`).join("\n")}\n`, 25],
  "a footnote": [`${paged}\n\nA note[^1].\n\n[^1]: The note.\n`, 15],
  // Read and written whole: one row at a time is still to be made.
  "one table": [
    `| a | b |\n| --- | --- |\n${LINES.map((line) => `| ${line} | fox |`).join("\n")}\n`,
    150,
  ],
};
for (const [name, [source, budget]] of Object.entries(SHAPES)) {
  let original = parse(source);
  let { doc } = original;
  const times = Array.from({ length: 15 }, (_, k) => {
    const at = doc.childCount >> 1;
    const block = doc.child(at).toJSON() as Json;
    let inner = block;
    while (inner.type !== "text") inner = inner.content![inner.content!.length >> 1]!;
    inner.text = `${inner.text}${k % 10}`;
    const t0 = performance.now();
    const result = saveChanges({
      original,
      doc,
      replacements: [{ from: at, to: at + 1, nodes: [block] }],
    });
    const took = performance.now() - t0;
    original = result.parse;
    doc = result.doc;
    return took;
  });
  const ms = times.sort((a, b) => a - b)[times.length >> 1]!;
  if (ms > budget) process.exitCode = 1;
  console.log(
    `${`phone: a letter saved, ${name}`.padEnd(48)} ${ms.toFixed(1).padStart(8)} ms  budget ${budget} ms  ${ms <= budget ? "ok" : "OVER"}`,
  );
}
console.log();

const vault = join(root, ".cache/obsidian-help");
let large = "";
if (existsSync(vault)) {
  const files = walk(vault).map((p) => readFileSync(p, "utf8"));
  const bytes = files.reduce((n, f) => n + f.length, 0);
  console.log(`help vault: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB`);
  const parses = time("parse all", () => files.map(parse));
  time("no-op save all (parse reused)", () => parses.map((p) => save({ original: p, doc: p.doc })));
  time("extract all", () => files.map(extract));
  // Concatenate English pages into a ~5k-line document.
  for (const p of walk(join(vault, "en"))) {
    const text = readFileSync(p, "utf8").replace(/^---[\s\S]*?\n---\n/, "");
    large += text + "\n\n";
    if (large.split("\n").length >= 5000) break;
  }
} else {
  console.log("help vault not downloaded (bun run fetch-corpus); using a synthetic large file");
  const chunk =
    "# Heading\n\nSome *text* with [[Link]] and `code`.\n\n- item\n- [ ] task\n\n> [!note] Callout\n> body\n\n";
  while (large.split("\n").length < 5000) large += chunk;
}

const lines = large.split("\n").length;
console.log(`\nlarge file: ${lines} lines, ${(large.length / 1e3).toFixed(0)} KB`);
const p = time("parse", () => parse(large), 5);
console.log(`  ${p.doc.childCount} top-level blocks`);
time("no-op save", () => save({ original: p, doc: p.doc }), 5);
const children: Node[] = [];
p.doc.forEach((c) => children.push(c));
const mid = Math.floor(children.length / 2);
children[mid] = schema.nodes.paragraph.create(null, schema.text("edited"));
const edited = p.doc.type.create(null, Fragment.fromArray(children));
time("one-block edit save (incl. verification)", () => save({ original: p, doc: edited }), 5);
time("extract", () => extract(large), 5);
const disk = large.replace(/\n\n/, "\n\nNew paragraph from disk.\n\n");
time("reconcile (disk + editor edits)", () => reconcile({ base: p, disk, doc: edited }), 5);
