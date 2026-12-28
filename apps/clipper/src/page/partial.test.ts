import { afterEach, describe, expect, it } from "bun:test";

import { readCut, removePrompt } from "./partial.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
const notFree = { "@type": "NewsArticle", isAccessibleForFree: false };

const isPartial = (...args: Parameters<typeof readCut>) => readCut(...args).partial;

describe("readCut", () => {
  it("is not partial for a whole article, even one marked not free", () => {
    const html = `<p>${words(900)}</p><p>The end.</p>`;
    expect(isPartial(document, [], html, 902)).toBe(false);
    expect(isPartial(document, [notFree], html, 902)).toBe(false);
  });

  it("notices a teaser's last words", () => {
    const html = `<p>${words(120)}</p><p>Subscribe to The Daily to continue reading.</p>`;
    expect(isPartial(document, [], html, 126)).toBe(true);
    const medium = `<p>${words(120)}</p><p>Create an account to read the full story.</p>`;
    expect(isPartial(document, [], medium, 128)).toBe(true);
  });

  it("leaves a free article's own last words", () => {
    const html = `<p>${words(300)}</p><p>Migrations are covered in the rest of this post series.</p>`;
    expect(readCut(document, [], html, 310)).toEqual({ partial: false, prompt: false });
    expect(readCut(document, [notFree], html, 310)).toEqual({ partial: true, prompt: true });
  });

  it("calls the last words a prompt only when something else agrees", () => {
    const html = `<p>${words(300)}</p><p>Subscribe to continue reading.</p>`;
    expect(readCut(document, [], html, 304)).toEqual({ partial: true, prompt: false });
    document.body.innerHTML = '<div class="paywall">Subscribe for unlimited access.</div>';
    expect(readCut(document, [], html, 304)).toEqual({ partial: true, prompt: true });
  });

  it("takes a sign-in invitation as a cut only on a page that is not free", () => {
    const html = `<p>${words(150)}</p><p>Already a subscriber? Sign in.</p>`;
    expect(isPartial(document, [], html, 155)).toBe(false);
    expect(isPartial(document, [notFree], html, 155)).toBe(true);
  });

  it("compares with the length the page declares", () => {
    const html = `<p>${words(200)}</p>`;
    expect(isPartial(document, [{ "@type": "Article", wordCount: 1500 }], html, 200)).toBe(true);
    expect(isPartial(document, [{ "@type": "Article", wordCount: 260 }], html, 200)).toBe(false);
  });

  it("notices the part marked for subscribers is missing", () => {
    const ld = {
      ...notFree,
      hasPart: { "@type": "WebPageElement", isAccessibleForFree: "False", cssSelector: ".paid" },
    };
    const html = `<p>${words(300)}</p>`;
    document.body.innerHTML = '<div class="paid"></div>';
    expect(isPartial(document, [ld], html, 300)).toBe(true);
    document.body.innerHTML = `<div class="paid"><p>${words(600)}</p></div>`;
    expect(isPartial(document, [ld], html, 300)).toBe(false);
  });

  it("notices a sign-in prompt where the story would go on", () => {
    document.body.innerHTML =
      '<div class="article-paywall"><h2>Keep going</h2><p>Subscribe for unlimited access.</p></div>';
    expect(isPartial(document, [notFree], `<p>${words(300)}</p>`, 300)).toBe(true);
    expect(isPartial(document, [], `<p>${words(300)}</p>`, 300)).toBe(false);
  });
});

describe("removePrompt", () => {
  it("drops the paywall's prompt from the end, and only that", () => {
    const root = document.createElement("div");
    root.innerHTML = `<article><p>${words(80)}</p><p>Photo: June Oh</p><hr><div><p>Thank you for your patience. Log in to your account, or subscribe for all of The Times.</p></div></article>`;
    removePrompt(root);
    expect(root.innerHTML).toBe(`<article><p>${words(80)}</p><p>Photo: June Oh</p></article>`);
  });

  it("keeps a long last paragraph that mentions subscribing", () => {
    const root = document.createElement("div");
    root.innerHTML = `<p>${words(80)} subscribe to continue reading</p>`;
    removePrompt(root);
    expect(root.innerHTML).toBe(`<p>${words(80)} subscribe to continue reading</p>`);
  });
});
