// A video as a clip: the thumbnail linked to the video, the description, the chapters and the
// transcript, every timestamp a link that plays the video from there. Built as a document and
// serialised by @lydie/markdown, so titles and captions are escaped the way Lydie reads them.
import type { Properties } from "@lydie/contract";
import { schema, serialize } from "@lydie/markdown";

import type { PageData } from "../page/extract.ts";
import type { Chapter, Cue, VideoData, VideoExtras } from "../page/video.ts";
import { parseClock } from "../page/youtube.ts";
import { fitMarkdown, restNote } from "./text.ts";

// "0:07", "18:40", "1:02:03": how YouTube writes times, for timestamps and the Duration property.
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function timestampUrl(video: Pick<VideoData, "provider" | "id" | "url">, seconds: number) {
  const t = Math.max(0, Math.floor(seconds));
  return video.provider === "vimeo"
    ? `${video.url}#t=${t}s`
    : `https://www.youtube.com/watch?v=${video.id}&t=${t}s`;
}

export function videoProperties(video: VideoData, published: string | null): Properties {
  const properties: Properties = { Site: video.provider === "vimeo" ? "Vimeo" : "YouTube" };
  if (video.channel) properties.Author = video.channel;
  if (published) properties.Published = published;
  if (video.duration) properties.Duration = formatClock(video.duration);
  return properties;
}

// A timestamp at the start of a line: "0:00 Intro", "(1:07) - Preview", "[12:30] | How".
const CHAPTER_LINE = /^[[(]?((?:\d+:)?\d{1,2}:\d{2})[\])]?\s*(?:[-–—:|·•]\s*)?(.*)$/;

// YouTube makes chapters of a description's timestamps when the first is 0:00 and there are at
// least three, in order.
export function chaptersFromDescription(description: string): Chapter[] {
  const chapters: Chapter[] = [];
  for (const line of description.split("\n")) {
    const match = CHAPTER_LINE.exec(stripBullet(line.trim()));
    const start = match ? parseClock(match[1]!) : null;
    if (start === null || !match?.[2]?.trim()) continue;
    const previous = chapters.at(-1);
    if (previous && start <= previous.start) break;
    chapters.push({ start, title: match[2].trim() });
  }
  return chapters.length >= 3 && chapters[0]!.start === 0 ? chapters : [];
}

export function chaptersOf(video: VideoData): Chapter[] {
  if (video.short) return [];
  const chapters = video.chapters.length
    ? video.chapters
    : chaptersFromDescription(video.description);
  return [...chapters].sort((a, b) => a.start - b.start);
}

const BULLET = /^(?:[-*•·▪►▶→✓✔✅]|\d{1,2}[.)])\s+/u;
const stripBullet = (line: string) => line.replace(BULLET, "");
// "-----", "=====", "▀▀▀▀▀": a line of one symbol, or of dashes and dots.
const DIVIDER = /^(?:([^\p{L}\p{N}\s])\1{2,}|[-=_*~—–─━•·. ]{3,})$/u;
const HASHTAGS_ONLY = /^(?:#[\p{L}\p{N}_]+[\s,]*)+$/u;
const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;
const TIMESTAMP = /(?<![\w:./])((?:\d+:)?\d{1,2}:\d{2})(?![\w:])/g;
const HANDLE = /(?<![\w@./])@[\w.-]{3,30}\w/g;

type Node = ReturnType<typeof schema.node>;
type Mark = ReturnType<typeof schema.mark>;
type Inline = Node;

const link = (href: string): Mark => schema.mark("link", { href });
const textNode = (value: string, marks?: readonly Mark[]) => schema.text(value, marks);
const paragraph = (content: Inline[]) => schema.node("paragraph", null, content);

// A URL without the punctuation that ends the sentence around it, or an unmatched ")".
function trimUrl(url: string): string {
  let out = url.replace(/[.,;:!?'"]+$/, "");
  while (out.endsWith(")") && (out.match(/\(/g) ?? []).length < (out.match(/\)/g) ?? []).length) {
    out = out.slice(0, -1).replace(/[.,;:!?'"]+$/, "");
  }
  return out;
}

// Text with its URLs, timestamps and (on YouTube) @handles as links.
export function linkify(value: string, video: VideoData): Inline[] {
  type Found = { at: number; text: string; href: string };
  const found: Found[] = [];
  for (const match of value.matchAll(URL_PATTERN)) {
    const url = trimUrl(match[0]);
    found.push({ at: match.index, text: url, href: url });
  }
  const free = (at: number, length: number) =>
    !found.some((f) => at < f.at + f.text.length && f.at < at + length);
  if (!video.short) {
    for (const match of value.matchAll(TIMESTAMP)) {
      const seconds = parseClock(match[1]!);
      if (seconds === null || (video.duration && seconds > video.duration)) continue;
      if (!free(match.index, match[0].length)) continue;
      found.push({ at: match.index, text: match[0], href: timestampUrl(video, seconds) });
    }
  }
  if (video.provider === "youtube") {
    for (const match of value.matchAll(HANDLE)) {
      if (!free(match.index, match[0].length)) continue;
      found.push({ at: match.index, text: match[0], href: `https://www.youtube.com/${match[0]}` });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const out: Inline[] = [];
  let at = 0;
  for (const f of found) {
    if (f.at > at) out.push(textNode(value.slice(at, f.at)));
    out.push(textNode(f.text, [link(f.href)]));
    at = f.at + f.text.length;
  }
  if (at < value.length) out.push(textNode(value.slice(at)));
  return out;
}

// A line that reads as an item of a list: a bullet, a timestamp, a link with its label, or a
// short "Label: value".
function listLike(line: string): boolean {
  if (BULLET.test(line) || CHAPTER_LINE.test(line)) return true;
  if (/^(?:[^\s:][^:]{0,60}:\s*)?https?:\/\/\S+$/.test(line)) return true;
  return line.length <= 80 && /^\p{L}[^:]{0,30}:\s+\S/u.test(line) && !/[.!?]$/.test(line);
}

const underlinable = (node: Node) =>
  node.textContent.length <= 60 &&
  node.childCount === 1 &&
  !node.firstChild!.marks.length &&
  !/[.!?,;]$/.test(node.textContent);

// The description as YouTube shows it, line by line: each line a paragraph, runs of list-like
// lines a list, dividers rules. Chapter lines are left out when the Chapters section lists them,
// with a "Chapters:" style line that introduced them.
export function descriptionNodes(video: VideoData, chapters: Chapter[]): Node[] {
  const lines = video.description
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    // "Features: • Fast • Small" (a list that lost its line breaks) as lines.
    .flatMap((line) =>
      line.split(" • ").length > 2
        ? line.split(" • ").map((part, i) => (i ? `• ${part}` : part))
        : [line],
    );
  const isChapter = (line: string) => {
    const match = CHAPTER_LINE.exec(stripBullet(line));
    const start = match ? parseClock(match[1]!) : null;
    return start !== null && chapters.some((c) => c.start === start);
  };
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (HASHTAGS_ONLY.test(line)) continue;
    if (isChapter(line)) {
      const intro = kept.at(-1);
      if (intro && intro.length <= 40 && intro.endsWith(":") && !isChapter(intro)) kept.pop();
      continue;
    }
    // "Listen on Spotify:" with its link on the next line reads as one line.
    const previous = kept.at(-1);
    const bareUrl = (value = "") => /^https?:\/\/\S+$/.test(value);
    if (previous?.endsWith(":") && bareUrl(line) && !bareUrl(lines[i + 1])) {
      kept[kept.length - 1] = `${previous} ${line}`;
      continue;
    }
    kept.push(line);
  }

  const nodes: Node[] = [];
  let items: string[] = [];
  let underlined = false;
  const flush = () => {
    if (items.length >= 2) {
      nodes.push(
        schema.node(
          "bulletList",
          null,
          items.map((item) =>
            schema.node("listItem", null, [paragraph(linkify(stripBullet(item), video))]),
          ),
        ),
      );
    } else if (items.length === 1) nodes.push(paragraph(linkify(items[0]!, video)));
    items = [];
  };
  for (const line of kept) {
    if (!line) {
      flush();
      continue;
    }
    if (DIVIDER.test(line) && line.replace(/\s/g, "").length >= 3) {
      flush();
      const previous = nodes.at(-1);
      // A short line underlined is a heading of the description's own: bold, not a rule.
      if (previous?.type.name === "paragraph" && underlinable(previous) && !underlined) {
        nodes[nodes.length - 1] = paragraph([
          textNode(previous.textContent, [schema.mark("bold")]),
        ]);
        underlined = true;
      } else if (previous && previous.type.name !== "horizontalRule") {
        nodes.push(schema.node("horizontalRule"));
      }
      continue;
    }
    underlined = false;
    if (listLike(line)) {
      items.push(line);
      continue;
    }
    flush();
    nodes.push(paragraph(linkify(line, video)));
  }
  flush();
  while (nodes.at(-1)?.type.name === "horizontalRule") nodes.pop();
  return nodes;
}

export type TranscriptParagraph = { start: number; text: string };

const SENTENCE_END = /[.!?。！？…]["'”’)\]」』）]*$/u;
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}、。，！？：；「」『』（）]/u;
// Sound cues ("[Music]", "[Applause]") and music notes: captions for the ear, not the reader.
const SOUND = /\[\s*[\p{L} ]{2,30}\s*\]|[♪♫]+/gu;
const SPEAKER = /^(?:>>|-\s)\s*/;

// Paragraphs of about three sentences break at a sentence end. Unpunctuated speech recognition
// breaks before a capital (it capitalises where it hears a sentence start), at a pause, or at the
// length cap.
const PARAGRAPH_MIN = 260;
const PARAGRAPH_MAX = 700;
const PAUSE_SECONDS = 6;

const weight = (value: string) =>
  value.length + 2 * (value.match(new RegExp(CJK, "gu"))?.length ?? 0);

function join(a: string, b: string): string {
  if (!a) return b;
  return CJK.test(a.at(-1)!) && CJK.test(b[0]!) ? a + b : `${a} ${b}`;
}

// Caption cues (a line or two each) as paragraphs; a chapter's start always starts a new one.
export function transcriptParagraphs(cues: Cue[], chapters: Chapter[]): TranscriptParagraph[] {
  const out: TranscriptParagraph[] = [];
  const starts = chapters.map((c) => c.start).filter((s) => s > 0);
  const ends = cues.filter((cue) => SENTENCE_END.test(cue.text)).length;
  const punctuated = ends >= cues.length * 0.1;
  let current: TranscriptParagraph | null = null;
  let previousStart = -Infinity;
  const close = () => {
    if (current?.text) out.push(current);
    current = null;
  };
  for (const cue of cues) {
    const raw = cue.text.replace(SOUND, " ").replace(/\s+/g, " ").trim();
    const speaker = SPEAKER.test(raw);
    const text = raw.replace(SPEAKER, "");
    if (!text) continue;
    if (current) {
      const c: TranscriptParagraph = current;
      const chapterStarts = starts.some((s) => c.start < s && cue.start >= s);
      const ended = SENTENCE_END.test(c.text);
      const size = weight(c.text);
      const pause = cue.start - previousStart > PAUSE_SECONDS;
      const capital = !punctuated && /^\p{Lu}/u.test(text);
      if (
        chapterStarts ||
        (speaker && ended) ||
        (ended && size >= PARAGRAPH_MIN) ||
        ((pause || capital) && size >= PARAGRAPH_MIN) ||
        size >= PARAGRAPH_MAX
      ) {
        close();
      }
    }
    current ??= { start: cue.start, text: "" };
    current.text = join(current.text, text);
    previousStart = cue.start;
  }
  close();
  return out;
}

function transcriptNodes(video: VideoData, chapters: Chapter[]): Node[] {
  const transcript = video.transcript;
  if (!transcript) return [];
  const nodes: Node[] = [schema.node("heading", { level: 2 }, [textNode("Transcript")])];
  if (transcript.generated) {
    const note = `Auto-generated captions (${transcript.label})`;
    nodes.push(paragraph([textNode(note, [schema.mark("italic")])]));
  }
  const paragraphs = transcriptParagraphs(transcript.cues, chapters);
  let next = 0;
  for (const p of paragraphs) {
    const at = timestampUrl(video, p.start);
    while (next < chapters.length && chapters[next]!.start <= p.start) {
      nodes.push(schema.node("heading", { level: 3 }, [textNode(chapters[next]!.title)]));
      next++;
    }
    nodes.push(paragraph([textNode(formatClock(p.start), [link(at)]), textNode(` ${p.text}`)]));
  }
  return nodes;
}

// Where the transcript was cut: the next paragraph's timestamp.
function cutNote(video: VideoData, kept: string, rest: string): string {
  const next = /(?:^|\n)## Transcript\n/.test(kept)
    ? /^\[([\d:]+)\]\(/m.exec(rest)?.[1]
    : undefined;
  return next
    ? `*The transcript stops at ${next}: the rest is longer than a clip can hold.*`
    : restNote(video.url);
}

export function videoMarkdown(video: VideoData): string {
  const chapters = chaptersOf(video);
  const head: Node[] = [];
  const thumbnail =
    video.thumbnail ||
    (video.provider === "youtube" ? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg` : "");
  const image = schema.node("image", { src: thumbnail, alt: video.title }, undefined, [
    link(video.url),
  ]);
  if (thumbnail) head.push(paragraph([image]));
  head.push(...descriptionNodes(video, chapters));
  if (chapters.length) {
    head.push(schema.node("heading", { level: 2 }, [textNode("Chapters")]));
    head.push(
      schema.node(
        "bulletList",
        null,
        chapters.map((c) =>
          schema.node("listItem", null, [
            paragraph([
              textNode(formatClock(c.start), [link(timestampUrl(video, c.start))]),
              textNode(` ${c.title}`),
            ]),
          ]),
        ),
      ),
    );
  }
  const markdown = serialize(
    schema.node("doc", null, [...head, ...transcriptNodes(video, chapters)]),
  );
  return fitMarkdown(markdown, (kept, rest) => cutNote(video, kept, rest));
}

// The page with what fetchVideoExtras found: YouTube's player data is about this video, so it
// wins over what the page showed.
export function withVideoExtras(page: PageData, extras: VideoExtras | null): PageData {
  if (!page.video) return page;
  if (!extras) return { ...page, video: { ...page.video, transcriptFailed: true } };
  return {
    ...page,
    video: {
      ...page.video,
      ...extras.details,
      // The page lists the largest thumbnail; the player API often stops short of it.
      thumbnail: page.video.thumbnail || extras.details.thumbnail || "",
      live: page.video.live || !!extras.details.live,
      ...(extras.transcript ? { transcript: extras.transcript } : {}),
      ...(extras.transcriptFailed ? { transcriptFailed: true } : {}),
    },
  };
}

// Whether the popup should ask the page for a transcript.
export function wantsTranscript(page: PageData): boolean {
  const video = page.video;
  return video?.provider === "youtube" && !video.live && !video.transcript;
}
