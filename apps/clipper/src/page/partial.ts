// Whether the article on the page is only the start of it: a paywall's teaser, or a story cut
// off until you sign in. Nothing here can tell for certain (a subscriber's page carries the same
// "not free" JSON-LD as everyone's), so each signal needs the page to look cut short as well.

// A teaser's last words. Strong on their own at the end of the text.
const CUT_OFF =
  /\b(?:to (?:continue|keep) reading|read the (?:full|whole|rest of the) (?:story|article|post)|(?:the )?rest of this (?:article|story|post)|(?:this|the) (?:article|story|post|content) is (?:only )?(?:available|reserved|exclusive) (?:to|for)|for (?:paid |paying )?subscribers only|create (?:a|an) (?:free )?account to read)\b/i;
// An invitation that only means a cut on a page that says it is not free.
const SIGN_IN =
  /\b(?:subscribe|subscription|subscriber|sign in|log in|create (?:a|an) (?:free )?account|become a (?:member|subscriber)|unlock)\b/i;
// Where sites put the prompt that replaces the rest of the story.
const PROMPTS =
  '[class*="paywall" i], [id*="paywall" i], [class*="regwall" i], [class*="piano" i], [id*="piano" i], [class*="meter-" i], [data-testid*="paywall" i]';

type Fields = Record<string, unknown>;

function isFalse(value: unknown): boolean {
  return value === false || (typeof value === "string" && value.trim().toLowerCase() === "false");
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parts(value: unknown): Fields[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.filter((v): v is Fields => !!v && typeof v === "object");
}

// textContent runs a heading into the next paragraph ("Keep goingSubscribe").
function spacedText(el: Element): string {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    parts.push(node.nodeValue ?? "");
  return parts.join(" ");
}

function visible(el: Element): boolean {
  const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
  return typeof check === "function" ? check.call(el) : !el.closest("[hidden]");
}

export function isPartial(
  doc: Document,
  jsonLd: unknown[],
  contentHtml: string,
  wordCount: number,
): boolean {
  if (!contentHtml) return false;
  const objects = jsonLd.filter((v): v is Fields => !!v && typeof v === "object");
  const notFree = objects.filter(
    (o) =>
      isFalse(o.isAccessibleForFree) ||
      parts(o.hasPart).some((p) => isFalse(p.isAccessibleForFree)),
  );

  // The page says how long the story is, and much less of it is here.
  for (const o of objects) {
    const declared = Math.max(
      Number(o.wordCount) || 0,
      typeof o.articleBody === "string" ? countWords(o.articleBody) : 0,
    );
    if (declared >= 200 && wordCount < declared * 0.6) return true;
  }

  const tail = textOf(contentHtml).slice(-280);
  if (CUT_OFF.test(tail)) return true;
  if (notFree.length === 0) return false;
  if (SIGN_IN.test(tail)) return true;

  // The part the page marks as for subscribers is missing or empty.
  const selectors = notFree.flatMap((o) =>
    parts(o.hasPart)
      .filter((p) => isFalse(p.isAccessibleForFree) && typeof p.cssSelector === "string")
      .map((p) => p.cssSelector as string),
  );
  for (const selector of selectors) {
    let found: Element[] = [];
    try {
      found = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    if (found.every((el) => countWords(spacedText(el)) < 40)) return true;
  }

  // A sign-in prompt is showing where the story would go on.
  for (const el of doc.querySelectorAll(PROMPTS)) {
    const text = spacedText(el);
    if (countWords(text) <= 150 && SIGN_IN.test(text) && visible(el)) return true;
  }
  return false;
}

const TRAILING = "p, h1, h2, h3, h4, h5, h6, li, div, section, aside, hr, blockquote";

// On a partial article, the paywall's prompt ("Subscribe to continue reading.") is not part of
// it: drop the last blocks while they are short and say only that.
export function removePrompt(root: Element): void {
  for (let i = 0; i < 4; i++) {
    const blocks = [...root.querySelectorAll(TRAILING)].filter(
      (el) => !el.querySelector(TRAILING) && (el.localName === "hr" || spacedText(el).trim()),
    );
    const last = blocks.at(-1);
    if (!last) return;
    const text = spacedText(last);
    const prompt =
      last.localName === "hr" ||
      (countWords(text) <= 60 && (CUT_OFF.test(text) || SIGN_IN.test(text)));
    if (!prompt) return;
    let el: Element = last;
    while (
      el.parentElement &&
      el.parentElement !== root &&
      el.parentElement.children.length === 1
    ) {
      el = el.parentElement;
    }
    el.remove();
  }
}
