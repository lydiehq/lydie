// A social post read from its page: who posted it, when, the caption and the pictures. Only
// Instagram so far. Its markup is generated (class names change), so this reads structure,
// addresses and `datetime`, never classes, and treats localised labels as hints at most. Every
// field falls back to the og tags, and those only when they belong to this post: the site is a
// single-page app, and after moving between posts the tags can still describe an earlier one.

export type PostKind = "photo" | "carousel" | "video";

export type PostData = {
  site: string;
  id: string;
  kind: PostKind;
  // The post's own address, without tracking parameters.
  url: string;
  handle: string;
  name: string;
  // ISO date-time, or "".
  published: string;
  // Plain text; "\n" between lines, "\n\n" between paragraphs.
  caption: string;
  hashtags: string[];
  images: { src: string; alt: string }[];
  // A carousel with slides that were not in the page.
  incomplete: boolean;
  // A video, or a carousel with one: only its poster frame is kept.
  video: boolean;
};

const INSTAGRAM_HOST = /(^|\.)instagram\.com$/;
const POST_PATH = /^\/(?:([\w.]+)\/)?(p|reel|reels|tv)\/([\w-]+)\/?$/;
const PROFILE_PATH = /^\/([\w.]+)\/?$/;
// Paths that look like a profile but are the site's own pages.
const NOT_PROFILES = new Set(["explore", "accounts", "direct", "reels", "stories", "p", "reel"]);

type PostUrl = { handle: string; video: boolean; id: string };

export function parsePostUrl(url: string): PostUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!INSTAGRAM_HOST.test(parsed.hostname)) return null;
  const match = POST_PATH.exec(parsed.pathname);
  if (!match?.[3]) return null;
  return { handle: match[1] ?? "", video: match[2] !== "p", id: match[3] };
}

export function extractPost(doc: Document, url: string): PostData | undefined {
  const at = parsePostUrl(url);
  if (!at) return undefined;
  const og = ogFor(doc, at.id);
  const root = doc.querySelector("main") ?? doc.body;
  if (!root) return undefined;

  const permalink = findPermalink(root, at.id);
  const handleFromLinks = permalink?.handle || at.handle || og.handle;
  const block = findCaption(root, handleFromLinks);
  const handle = handleFromLinks || block?.handle || profileHeaderHandle(root) || "";

  const caption = block ? block.caption : og.caption;
  const hashtags = block?.hashtags.length ? block.hashtags : hashtagsIn(caption);
  const media = findMedia(root, doc.baseURI);
  const video = at.video || media.video;
  let images = media.images;
  if (!images.length && og.image) images = [{ src: og.image, alt: "" }];
  if (!caption && !images.length) return undefined;

  const kind: PostKind = media.carousel ? "carousel" : video ? "video" : "photo";
  return {
    site: "Instagram",
    id: at.id,
    kind,
    url: `https://www.instagram.com/${at.video ? "reel" : "p"}/${at.id}/`,
    handle,
    name: og.name,
    published: permalink?.published || block?.published || "",
    caption,
    hashtags,
    images,
    incomplete: media.incomplete,
    video,
  };
}

type Og = { handle: string; name: string; caption: string; image: string };

function ogFor(doc: Document, id: string): Og {
  const meta = (property: string) =>
    doc.querySelector(`meta[property="${property}"]`)?.getAttribute("content")?.trim() ?? "";
  const ogUrl = parsePostUrl(meta("og:url"));
  if (ogUrl?.id !== id) return { handle: "", name: "", caption: "", image: "" };
  const title = meta("og:title");
  // `<Name> on Instagram: "<caption…>"`, and the description ends with the same quote. Without
  // English the name is not taken; the caption still is, by its quotes.
  const name = /^(.+?) on Instagram\b/.exec(title)?.[1]?.replace(/\s*\(@[\w.]+\)$/, "") ?? "";
  const quoted = (text: string) => /:\s*[“"]([\s\S]*)[”"]\s*$/.exec(text)?.[1]?.trim() ?? "";
  const captions = [quoted(meta("og:description")), quoted(title)];
  const caption = captions.reduce((a, b) => (b.length > a.length ? b : a), "");
  const image = meta("og:image");
  return {
    handle: ogUrl.handle,
    name,
    caption: normaliseText(caption),
    image: image.startsWith("https:") ? image : "",
  };
}

function pathOf(a: Element): string {
  try {
    return new URL(a.getAttribute("href") ?? "", "https://www.instagram.com/").pathname;
  } catch {
    return "";
  }
}

function profileHandle(a: Element): string {
  const handle = PROFILE_PATH.exec(pathOf(a))?.[1] ?? "";
  return handle && !NOT_PROFILES.has(handle) ? handle : "";
}

// The post's own time, `<a href="/<handle>/p/<id>/"><time datetime>`: comments link to
// `/p/<id>/c/<comment>/`, and the grid below to other posts.
function findPermalink(root: Element, id: string): { handle: string; published: string } | null {
  for (const time of root.querySelectorAll("a[href] time[datetime]")) {
    const link = time.closest("a[href]");
    const at = link ? POST_PATH.exec(pathOf(link)) : null;
    if (at?.[3] === id) return { handle: at[1] ?? "", published: time.getAttribute("datetime")! };
  }
  return null;
}

type CaptionBlock = { handle: string; published: string; caption: string; hashtags: string[] };

// The caption is the first entry of the comment list, and the only one whose time is not a link.
// The handle's link sits beside that time, and the caption text follows their shared parent.
function findCaption(root: Element, expectedHandle: string): CaptionBlock | null {
  const time = [...root.querySelectorAll("time[datetime]")].find(
    (t) => !t.closest('a, [role="link"]'),
  );
  if (!time) return null;
  let line: Element | null = time;
  let handle = "";
  for (let depth = 0; line && !handle; depth++) {
    line = depth < 4 ? line.parentElement : null;
    handle = line
      ? ([...line.querySelectorAll("a[href]")].map(profileHandle).find(Boolean) ?? "")
      : "";
  }
  if (!line || (expectedHandle && handle !== expectedHandle)) return null;
  for (let depth = 0; line && depth < 2; depth++, line = line.parentElement) {
    for (let next = line.nextElementSibling; next; next = next.nextElementSibling) {
      if (next.querySelector("time") || !next.textContent?.trim()) continue;
      return {
        handle,
        published: time.getAttribute("datetime") ?? "",
        caption: normaliseText(textOf(next)),
        hashtags: [...next.querySelectorAll('a[href*="/explore/tags/"]')]
          .map((a) => a.textContent?.trim().replace(/^#/, "") ?? "")
          .filter(Boolean),
      };
    }
  }
  return null;
}

// The profile link in the post's header shows the handle as its text.
function profileHeaderHandle(root: Element): string {
  for (const a of root.querySelectorAll("a[href]")) {
    const handle = profileHandle(a);
    if (handle && a.textContent?.trim() === handle) return handle;
  }
  return "";
}

const BLOCKS = new Set(["DIV", "P", "LI", "H1", "H2", "H3", "BLOCKQUOTE"]);

function textOf(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  if (element.tagName === "BR") return "\n";
  if (element.tagName === "IMG") return element.getAttribute("alt") ?? "";
  const inner = [...element.childNodes].map(textOf).join("");
  return BLOCKS.has(element.tagName) ? `\n${inner}\n` : inner;
}

function normaliseText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function hashtagsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]!))];
}

type Media = {
  images: { src: string; alt: string }[];
  carousel: boolean;
  video: boolean;
  incomplete: boolean;
};

// The post's pictures are never links; profile pictures and the grid of more posts always are.
// The login dialog shown to visitors who are signed out sits over the post and is not it.
function isMedia(element: Element): boolean {
  return !element.closest('a, [role="link"], [role="dialog"], header, nav, footer');
}

function imageSource(img: Element, base: string): string {
  let best = "";
  let bestWidth = 0;
  for (const part of (img.getAttribute("srcset") ?? "").split(",")) {
    const [src, size] = part.trim().split(/\s+/);
    const width = Number.parseInt(size ?? "", 10);
    if (src && width > bestWidth) [best, bestWidth] = [src, width];
  }
  const raw = best || img.getAttribute("src") || "";
  try {
    const url = new URL(raw, base);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

// Icons and emoji drawn as images say how small they are.
function tooSmall(img: Element): boolean {
  const width = Number(img.getAttribute("width") ?? Number.NaN);
  const height = Number(img.getAttribute("height") ?? Number.NaN);
  return width < 150 || height < 150;
}

function mediaImage(scope: Element, base: string): { src: string; alt: string } | null {
  for (const img of scope.querySelectorAll("img")) {
    if (!isMedia(img) || tooSmall(img)) continue;
    const src = imageSource(img, base);
    if (src) return { src, alt: img.getAttribute("alt")?.trim() ?? "" };
  }
  const video = scope.querySelector("video");
  const poster = video && isMedia(video) ? (video.getAttribute("poster") ?? "") : "";
  return poster.startsWith("https:") ? { src: poster, alt: "" } : null;
}

function translateX(li: Element): number | null {
  const match = /translateX\((-?[\d.]+)px\)/.exec(li.getAttribute("style") ?? "");
  return match ? Number(match[1]) : null;
}

function findMedia(root: Element, base: string): Media {
  for (const list of root.querySelectorAll("ul")) {
    if (!isMedia(list)) continue;
    const items = [...list.children].filter((li) => li.tagName === "LI");
    const placed = items
      .map((li) => ({ li, x: translateX(li), image: mediaImage(li, base) }))
      .filter((s): s is typeof s & { x: number } => s.x !== null);
    const filled = placed.filter((s) => s.li.children.length).sort((a, b) => a.x - b.x);
    const slides = filled.filter((s) => s.image);
    if (!slides.length) continue;
    return {
      images: slides.map((s) => s.image!),
      carousel: true,
      video: filled.some((s) => s.li.querySelector("video")),
      incomplete:
        slides.length < filled.length ||
        !allSlidesLoaded(
          filled.map((s) => s.x),
          placed.filter((s) => !s.li.children.length).map((s) => s.x),
        ),
    };
  }

  const video = [...root.querySelectorAll("video")].find(isMedia);
  if (video) {
    let scope: Element = video;
    for (let depth = 0; depth < 3 && scope.parentElement; depth++) {
      scope = scope.parentElement;
      const poster = mediaImage(scope, base);
      if (poster) return { images: [poster], carousel: false, video: true, incomplete: false };
    }
    return { images: [], carousel: false, video: true, incomplete: false };
  }

  const image = mediaImage(root, base);
  return { images: image ? [image] : [], carousel: false, video: false, incomplete: false };
}

// Only the slide on screen and its neighbours are in the page. They sit a slide's width apart,
// and the empty spacer sits after the last slide, so the spacer says how many there are.
function allSlidesLoaded(xs: number[], spacers: number[]): boolean {
  const widths = xs.slice(1).map((x, i) => x - xs[i]!);
  const width = Math.min(...widths);
  const end = Math.max(...spacers);
  if (!widths.length || !(width > 0) || !Number.isFinite(end)) return false;
  const total = Math.round(end / width);
  const indexes = new Set(xs.map((x) => Math.round(x / width)));
  return total === xs.length && [...indexes].every((i) => i >= 0 && i < total);
}
