// The built page in real browsers, with the app's side of the bridge stubbed. WebKit is iOS's engine,
// Chromium Android's. Run: `bun run test:e2e:editor` (builds first). Prints sizes and timings.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium, webkit } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";

import { decodeToNative, encodeMessage } from "../../src/editor/protocol.ts";
import type { ToNativeMessage, ToWebMessage } from "../../src/editor/protocol.ts";

const FILE = join(import.meta.dir, "..", "dist", "editor.html");
const URL = pathToFileURL(FILE).href;
// Screenshots go here when set.
const SHOTS = process.env.SHOTS;

type Sent = { at: number; data: string };
declare global {
  interface Window {
    sent: Sent[];
  }
}

const MARKDOWN = `# Trip  to *Lisbon*

Some __bold__ text, a [link](https://example.com/a) and [[Packing list#Clothes|a page]].

*   One
*   Two

- [ ] Book the flat

> [!tip]- Folded
> Hidden

| a | b |
|---|:-:|
| 1 | 2 |

\`\`\`ts
const x = 1;
\`\`\`

Inline $x^2$ math.

![[Ideas.base]]
`;

function init(docId: string, markdown: string): ToWebMessage {
  return {
    type: "init",
    docId,
    markdown,
    editable: true,
    colorScheme: "light",
    fontScale: 1,
    insets: { top: 0, right: 0, bottom: 34, left: 0 },
  };
}

// About `kb` KB of what notes hold.
function longDocument(kb: number): string {
  const out: string[] = [];
  for (let i = 1, size = 0; size < kb * 1024; i++) {
    const part = `## Section ${String(i)}

A paragraph with **bold**, *italic*, \`code\` and a [link](https://example.com/${String(i)}). It goes on for a while, as paragraphs do, until it has said what it had to say about [[Page ${String(i)}]].

- First point of ${String(i)}
- Second point
  - Nested under it

To do:

- [x] Done
- [ ] Not done

> A quote that closes the section.
`;
    out.push(part);
    size += part.length + 1;
  }
  return out.join("\n");
}

describe.each([
  ["webkit", webkit],
  ["chromium", chromium],
])("the built editor in %s", (name, type) => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let requests: string[];

  beforeAll(async () => {
    browser = await type.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  beforeEach(async () => {
    await context?.close();
    context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    page = await context.newPage();
    requests = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.addInitScript(() => {
      window.sent = [];
      Object.assign(window, {
        ReactNativeWebView: {
          postMessage: (data: string) => window.sent.push({ at: performance.now(), data }),
        },
      });
    });
    await page.goto(URL);
    await next("ready");
  });

  async function received(): Promise<(ToNativeMessage & { at: number })[]> {
    const sent = await page.evaluate(() => window.sent);
    return sent.map(({ at, data }) => {
      const decoded = decodeToNative(data);
      if (!decoded.ok) throw new Error(decoded.error);
      return { ...decoded.message, at };
    });
  }

  type Of<T extends ToNativeMessage["type"]> = Extract<ToNativeMessage, { type: T }> & {
    at: number;
  };
  async function next<T extends ToNativeMessage["type"]>(
    kind: T,
    match: (message: Of<T>) => boolean = () => true,
  ): Promise<Of<T>> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const all = await received();
      const found = all.find((m): m is Of<T> => m.type === kind && match(m as Of<T>));
      if (found) return found;
      if (Date.now() > deadline) {
        const seen = all.map((m) => (m.type === "error" ? `error: ${m.message}` : m.type));
        throw new Error(`No ${kind}; got ${seen.join(", ")}`);
      }
      await Bun.sleep(20);
    }
  }

  // As react-native-webview delivers it on iOS.
  const send = (message: ToWebMessage) =>
    page.evaluate((data) => {
      const at = performance.now();
      window.dispatchEvent(new MessageEvent("message", { data }));
      return at;
    }, encodeMessage(message));

  const open = async (docId: string, markdown: string) => {
    const at = await send(init(docId, markdown));
    const rendered = await next("rendered", (m) => m.docId === docId);
    return rendered.at - at;
  };

  const caretAtEndOf = async (text: string) => {
    // Right of the text: the block is as wide as the page.
    const block = page.getByText(text, { exact: true }).first();
    const box = (await block.boundingBox())!;
    await block.click({ position: { x: box.width - 4, y: box.height / 2 } });
    // The editor reads the browser's selection a moment after it changes.
    await Bun.sleep(50);
  };

  const noErrors = async () => {
    expect((await received()).filter((m) => m.type === "error")).toEqual([]);
  };

  test("typing reports the new body, with only the edited block rewritten", async () => {
    await open("a", MARKDOWN);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-light.png`), fullPage: true });
    await send({ type: "flush", id: 1 });
    await next("flushed");
    expect((await received()).filter((m) => m.type === "change")).toEqual([]);

    await caretAtEndOf("Two");
    await page.keyboard.type(" and a half", { delay: 5 });
    const change = await next("change");
    expect(change.docId).toBe("a");
    expect(change.markdown).toBe(MARKDOWN.replace("*   Two", "*   Two and a half"));
    expect(requests).toEqual([URL]);
    await noErrors();
  });

  test("commands format, the state follows, and undo stays within the document", async () => {
    await open("a", "First document\n");
    await caretAtEndOf("First document");
    await page.keyboard.type("!");
    await open("b", "Second\n");
    // The edit to the first one was reported when the second opened, as the first one's.
    const left = await next("change");
    expect(left).toMatchObject({ docId: "a", markdown: "First document!\n", revision: 1 });

    await send({ type: "command", command: "undo" });
    await send({ type: "command", command: "focus" });
    await next("state", (m) => m.state.docId === "b" && m.state.focused && !m.state.canUndo);
    await send({ type: "command", command: "heading2" });
    await next("state", (m) => m.state.block === "heading2" && m.state.canUndo);
    await send({ type: "flush", id: 1 });
    await next("flushed");
    const change = await next("change", (m) => m.docId === "b");
    expect(change).toMatchObject({ markdown: "## Second\n", revision: 2 });
    await send({ type: "command", command: "bold" });
    await next("state", (m) => m.state.marks.includes("bold"));
    await send({ type: "command", command: "blur" });
    await next("state", (m) => !m.state.focused && m.state.block === "heading2");
    await noErrors();
  });

  test("taps on links go to the app: no navigation, no focus", async () => {
    await open("a", MARKDOWN);
    await page.getByText("link", { exact: true }).tap();
    await next(
      "openLink",
      (m) => m.link.kind === "href" && m.link.href === "https://example.com/a",
    );
    await page.getByText("a page", { exact: true }).tap();
    const wiki = await next("openLink", (m) => m.link.kind === "wiki");
    expect(wiki.link).toEqual({
      kind: "wiki",
      target: "Packing list",
      heading: "Clothes",
      blockId: null,
    });
    await page.locator('[data-type="embed"]').tap();
    const embed = await next("openLink", (m) => m.link.kind === "embed");
    expect(embed.link).toMatchObject({ target: "Ideas.base" });
    expect(page.url()).toBe(URL);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await noErrors();
  });

  test("the block menu works by touch", async () => {
    await open("a", "Line\n");
    await caretAtEndOf("Line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/quo", { delay: 20 });
    const item = page.getByRole("option", { name: "Blockquote" });
    await item.waitFor();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-menu.png`) });
    await item.tap();
    await page.keyboard.type("Said");
    const change = await next("change", (m) => m.markdown.includes("Said"));
    expect(change.markdown).toBe("Line\n\n> Said\n");
    await noErrors();
  });

  test("a change from outside keeps the caret; the editor's own save coming back is nothing", async () => {
    await open("a", "One\n\nTwo\n");
    await caretAtEndOf("Two");
    await send({ type: "setContent", docId: "a", markdown: "One, edited\n\nNew\n\nTwo\n" });
    await page.getByText("One, edited").waitFor();
    await page.keyboard.type("!");
    const first = await next("change");
    expect(first.markdown).toBe("One, edited\n\nNew\n\nTwo!\n");
    await page.keyboard.type("?");
    const second = await next("change", (m) => m.revision === 2);
    await send({ type: "setContent", docId: "a", markdown: first.markdown });
    await send({ type: "setContent", docId: "other", markdown: "Not this one" });
    expect(await page.locator("[data-doc-content]").innerText()).toContain("Two!?");
    expect(second.markdown).toBe("One, edited\n\nNew\n\nTwo!?\n");
    await noErrors();
  });

  test("the caret stays clear of what native views cover, in dark mode too", async () => {
    await open("a", longDocument(5));
    await send({ type: "setAppearance", colorScheme: "dark", fontScale: 1.3 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-dark.png`) });
    const line = page.getByText("First point of 1", { exact: true });
    await line.click();
    await Bun.sleep(50);
    await send({ type: "setInsets", insets: { top: 0, right: 0, bottom: 500, left: 0 } });
    await Bun.sleep(100);
    // A collapsed range has no box of its own everywhere: the caret's one-line block has.
    const caret = await page.evaluate(
      () => window.getSelection()!.anchorNode!.parentElement!.getBoundingClientRect().bottom,
    );
    expect(caret).toBeGreaterThan(0);
    expect(caret).toBeLessThanOrEqual(844 - 500);
    await noErrors();
  });

  test("no script runs from a document, and nothing is fetched", async () => {
    let hits = 0;
    using server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => {
        hits++;
        return new Response("");
      },
    });
    const host = `http://127.0.0.1:${String(server.port)}`;
    await open(
      "a",
      `<img src="${host}/x.png" onerror="window.hacked = 1">\n\n` +
        `![remote](${host}/y.png)\n\n[x](javascript:window.hacked=1)\n`,
    );
    const link = page.getByText("x", { exact: true });
    if (await link.count()) await link.first().tap();
    await page.evaluate(() => {
      const el = document.createElement("div");
      el.innerHTML = '<img src="data:," onerror="window.hacked = 1">';
      document.body.append(el);
    });
    await Bun.sleep(200);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    const refused = await page.evaluate(
      (url) =>
        fetch(url).then(
          () => false,
          () => true,
        ),
      host,
    );
    expect(refused).toBe(true);
    expect(hits).toBe(0);
  });

  test("refuses what is not a message", async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new MessageEvent("message", { data: '{"v":9,"type":"init"}' })),
    );
    expect((await next("error")).message).toContain("version 9");
  });

  test("timings", async () => {
    const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
    const ready: number[] = [];
    for (let i = 0; i < 7; i++) {
      await page.reload();
      ready.push((await next("ready")).at);
    }
    const doc = longDocument(50);
    const cold = await open("cold", doc);
    const warm: number[] = [];
    for (let i = 0; i < 7; i++) {
      warm.push(await open(`warm-${String(i)}`, `${doc}\nVisit ${String(i)}\n`));
    }
    const short: number[] = [];
    for (let i = 0; i < 7; i++) short.push(await open(`short-${String(i)}`, `${MARKDOWN}${i}\n`));
    const raw = await Bun.file(FILE).bytes();
    const ms = (value: number) => `${value.toFixed(0)} ms`;
    console.log(
      `${name}: ${(raw.length / 1024).toFixed(0)} KB, ${(Bun.gzipSync(raw).length / 1024).toFixed(0)} KB gzipped; ` +
        `load → ready ${ms(median(ready))}; ${(doc.length / 1024).toFixed(0)} KB document: ` +
        `first ${ms(cold)}, then ${ms(median(warm))}; 0.5 KB document ${ms(median(short))}`,
    );
    expect(median(warm)).toBeLessThan(1000);
    await noErrors();
  });
});
