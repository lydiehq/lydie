import { describe, expect, it } from "bun:test";

import { extractPost, parsePostUrl } from "./post.ts";

// Hand-written to the structure the site serves (no class names, as the reader uses none). The
// account, captions and addresses are made up.
const CDN = "https://cdn.example.com";

function documentOf(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function og(path: string, caption = "Spring in the greenhouse…"): string {
  return `
    <meta property="og:url" content="https://www.instagram.com${path}">
    <meta property="og:title" content="Moss &amp; Fern on Instagram: &quot;${caption}&quot;">
    <meta property="og:description" content="12 likes, 3 comments - mossandfern on October 4, 2026: &quot;${caption}&quot;">
    <meta property="og:image" content="${CDN}/og.jpg">`;
}

const header = `
  <div>
    <span role="link"><img alt="mossandfern's profile picture" src="${CDN}/pp.jpg"></span>
    <a role="link" href="/mossandfern/">mossandfern</a>
  </div>`;

const captionBlock = `
  <div>
    <a role="link" href="/mossandfern/"><img alt="mossandfern's profile picture" src="${CDN}/pp.jpg"></a>
    <div>
      <div>
        <a role="link" href="/mossandfern/">mossandfern</a>
        <time datetime="2026-10-04T22:06:34.000Z" title="Oct 5, 2026">8w</time>
      </div>
      <span>Spring in the   greenhouse<br><br>Repotted the ferns with <a role="link" href="/fernfriend/">@fernfriend</a><br>and some moss<br><br><a role="link" href="/explore/tags/ferns/">#ferns</a> <a role="link" href="/explore/tags/moss/">#moss</a></span>
    </div>
  </div>`;

const comment = `
  <div>
    <a role="link" href="/fernfriend/"><img alt="fernfriend's profile picture" src="${CDN}/pp2.jpg"></a>
    <div>
      <div>
        <a role="link" href="/fernfriend/">fernfriend</a>
        <a role="link" href="/p/CAR0usel1/c/1234/"><time datetime="2026-10-06T08:00:00.000Z">7w</time></a>
      </div>
      <span>Lovely!</span>
    </div>
  </div>`;

function permalink(path: string): string {
  return `<a role="link" href="${path}"><time datetime="2026-10-04T22:06:32.000Z" title="Oct 5, 2026">October 4</time></a>`;
}

const morePosts = `
  <div>
    <span>More posts from mossandfern</span>
    <a href="/mossandfern/p/OTHERp0st1/"><img alt="Photo by Moss &amp; Fern" src="${CDN}/other-1.jpg"></a>
    <a href="/mossandfern/p/OTHERp0st2/"><img alt="Photo by Moss &amp; Fern" src="${CDN}/other-2.jpg"></a>
  </div>`;

const loginDialog = `<div role="dialog"><img alt="" src="${CDN}/login-art.png"><a href="/accounts/login/">Log in</a></div>`;

function page(head: string, main: string): Document {
  return documentOf(
    `<html><head>${head}</head><body><main>${main}</main>${loginDialog}</body></html>`,
  );
}

function carousel(spacerX: number): string {
  return `
    <div role="presentation"><ul>
      <li style="transform: translateX(${spacerX}px); width: 1px;"></li>
      <li style="transform: translateX(599px);"><img alt="Photo by Moss &amp; Fern. May be an image of a plant." crossorigin="anonymous" src="${CDN}/slide-2.jpg?sig=b"></li>
      <li style="transform: translateX(0px);"><img alt="Photo by Moss &amp; Fern." crossorigin="anonymous" src="${CDN}/slide-1.jpg?sig=a"></li>
    </ul></div>
    <button aria-label="Next"></button>`;
}

describe("parsePostUrl", () => {
  it("reads the post's id and kind, with or without the handle", () => {
    expect(parsePostUrl("https://www.instagram.com/p/CAR0usel1/")).toEqual({
      handle: "",
      video: false,
      id: "CAR0usel1",
    });
    expect(parsePostUrl("https://instagram.com/mossandfern/reel/REEL_0001/?igsh=x")).toEqual({
      handle: "mossandfern",
      video: true,
      id: "REEL_0001",
    });
  });

  it("is nothing for other pages and other sites", () => {
    expect(parsePostUrl("https://www.instagram.com/mossandfern/")).toBeNull();
    expect(parsePostUrl("https://www.instagram.com/explore/tags/ferns/")).toBeNull();
    expect(parsePostUrl("https://example.com/p/CAR0usel1/")).toBeNull();
  });
});

describe("extractPost", () => {
  it("reads a carousel: slides in order, caption as text, author and date", () => {
    const doc = page(
      og("/mossandfern/p/CAR0usel1/"),
      `${header}${carousel(1797)}<ul>${captionBlock}${comment}</ul>${permalink("/mossandfern/p/CAR0usel1/")}${morePosts}`,
    );
    const post = extractPost(doc, "https://www.instagram.com/p/CAR0usel1/?img_index=1");
    expect(post).toEqual({
      site: "Instagram",
      id: "CAR0usel1",
      kind: "carousel",
      url: "https://www.instagram.com/p/CAR0usel1/",
      handle: "mossandfern",
      name: "Moss & Fern",
      published: "2026-10-04T22:06:32.000Z",
      caption:
        "Spring in the greenhouse\n\nRepotted the ferns with @fernfriend\nand some moss\n\n#ferns #moss",
      hashtags: ["ferns", "moss"],
      images: [
        { src: `${CDN}/slide-1.jpg?sig=a`, alt: "Photo by Moss & Fern." },
        {
          src: `${CDN}/slide-2.jpg?sig=b`,
          alt: "Photo by Moss & Fern. May be an image of a plant.",
        },
      ],
      // The spacer after the third slide: one slide was not loaded.
      incomplete: true,
      video: false,
    });
  });

  it("knows when every slide of a carousel was loaded", () => {
    const doc = page("", `${header}${carousel(1198)}<ul>${captionBlock}</ul>`);
    const post = extractPost(doc, "https://www.instagram.com/p/CAR0usel1/");
    expect(post?.images).toHaveLength(2);
    expect(post?.incomplete).toBe(false);
  });

  it("reads a reel: its poster frame, not the streamed video", () => {
    const doc = page(
      og("/mossandfern/reel/REEL0001/"),
      `${header}
      <div>
        <video playsinline src="blob:https://www.instagram.com/0f3a"></video>
        <div role="group" aria-label="Video player"><img alt="" src="${CDN}/poster.jpg"></div>
      </div>
      <ul>${captionBlock}</ul>${permalink("/mossandfern/reel/REEL0001/")}${morePosts}`,
    );
    const post = extractPost(doc, "https://www.instagram.com/reel/REEL0001/");
    expect(post).toMatchObject({
      kind: "video",
      url: "https://www.instagram.com/reel/REEL0001/",
      handle: "mossandfern",
      images: [{ src: `${CDN}/poster.jpg`, alt: "" }],
      video: true,
      incomplete: false,
    });
  });

  it("reads a single photo and leaves the grid of more posts out", () => {
    const doc = page(
      "",
      `${header}<div><div><img alt="Photo by Moss &amp; Fern" src="${CDN}/photo.jpg"></div></div>
      <ul>${captionBlock}</ul>${permalink("/mossandfern/p/PH0TO0001/")}${morePosts}`,
    );
    const post = extractPost(doc, "https://www.instagram.com/mossandfern/p/PH0TO0001/");
    expect(post?.kind).toBe("photo");
    expect(post?.images.map((i) => i.src)).toEqual([`${CDN}/photo.jpg`]);
  });

  it("a post without a caption keeps its picture and author, with no caption", () => {
    const doc = page(
      `<meta property="og:url" content="https://www.instagram.com/mossandfern/p/N0CAPTION/">
       <meta property="og:title" content="Moss &amp; Fern on Instagram">`,
      `${header}<div><img alt="" src="${CDN}/photo.jpg"></div>
      <ul>${comment}</ul>${permalink("/mossandfern/p/N0CAPTION/")}${morePosts}`,
    );
    const post = extractPost(doc, "https://www.instagram.com/p/N0CAPTION/");
    expect(post).toMatchObject({ handle: "mossandfern", caption: "", hashtags: [] });
    expect(post?.images).toHaveLength(1);
  });

  it("falls back to the og tags when the page's structure is not found", () => {
    const doc = page(og("/mossandfern/p/0Gonly001/", "Ferns #ferns"), `<div>${morePosts}</div>`);
    const post = extractPost(doc, "https://www.instagram.com/p/0Gonly001/");
    expect(post).toMatchObject({
      handle: "mossandfern",
      caption: "Ferns #ferns",
      hashtags: ["ferns"],
      images: [{ src: `${CDN}/og.jpg`, alt: "" }],
      published: "",
    });
  });

  it("ignores og tags left over from an earlier post", () => {
    const stale = og("/mossandfern/p/EARLIER01/", "An earlier caption");
    const withPhoto = page(stale, `<div><img alt="" src="${CDN}/photo.jpg"></div>`);
    const post = extractPost(withPhoto, "https://www.instagram.com/p/NEWER0001/");
    expect(post?.caption).toBe("");
    expect(post?.name).toBe("");
    expect(post?.images.map((i) => i.src)).toEqual([`${CDN}/photo.jpg`]);

    expect(extractPost(page(stale, morePosts), "https://www.instagram.com/p/NEWER0001/")).toBe(
      undefined,
    );
  });

  it("does not take someone else's comment as the caption", () => {
    const doc = page(
      "",
      `<div><img alt="" src="${CDN}/photo.jpg"></div>
      <ul><div><a href="/fernfriend/">fernfriend</a><time datetime="2026-10-06T08:00:00.000Z">7w</time></div><span>Lovely!</span></ul>
      ${permalink("/mossandfern/p/PH0TO0001/")}`,
    );
    const post = extractPost(doc, "https://www.instagram.com/p/PH0TO0001/");
    expect(post?.handle).toBe("mossandfern");
    expect(post?.caption).toBe("");
  });

  it("is nothing on a page that is not a post", () => {
    const doc = page(og("/mossandfern/p/CAR0usel1/"), `${header}${morePosts}`);
    expect(extractPost(doc, "https://www.instagram.com/mossandfern/")).toBeUndefined();
    expect(extractPost(doc, "https://example.com/p/CAR0usel1/")).toBeUndefined();
  });
});
