// A video page (YouTube, Vimeo): what the clip's video type needs, read from the page. YouTube's
// transcript is the one thing a clip fetches (fetchVideoExtras), after the page is read; see
// AGENTS.md for which requests and why.
import {
  chaptersFromData,
  cuesFromJson3,
  dataVideoId,
  detailsFromPlayer,
  parseVideoUrl,
  pickCaptionTrack,
  transcriptOf,
} from "./youtube.ts";
import type { VideoRef } from "./youtube.ts";

export type Chapter = { start: number; title: string };
export type Cue = { start: number; text: string };
export type Transcript = {
  language: string;
  // The language's name, as YouTube lists the track ("English").
  label: string;
  // Speech recognition, not captions someone wrote.
  generated: boolean;
  cues: Cue[];
};

export type VideoData = VideoRef & {
  title: string;
  channel: string;
  published: string;
  // Seconds; null when the page doesn't say (or the stream is live).
  duration: number | null;
  thumbnail: string;
  // Plain text, line breaks as the creator wrote them.
  description: string;
  chapters: Chapter[];
  // Live now or not started yet: no transcript, no duration.
  live: boolean;
  // null until fetchVideoExtras has run (YouTube), or when there is none.
  transcript: Transcript | null;
  // There may be one: asking for it failed.
  transcriptFailed?: boolean;
};

export type VideoExtras = {
  details: Partial<VideoData>;
  transcript: Transcript | null;
  transcriptFailed?: boolean;
};

export function readVideo(doc: Document, href: string, jsonLd: unknown[]): VideoData | null {
  const ref = parseVideoUrl(href);
  if (!ref) return null;
  const video: VideoData = {
    ...ref,
    title: "",
    channel: "",
    published: "",
    duration: null,
    thumbnail: "",
    description: "",
    chapters: [],
    live: false,
    transcript: null,
  };
  const ld = videoObject(jsonLd, ref);
  if (ld) {
    video.title = decodeEntities(text(ld.name));
    video.description = decodeEntities(text(ld.description));
    video.published = text(ld.uploadDate);
    video.duration = isoSeconds(text(ld.duration));
    video.thumbnail = first(ld.thumbnailUrl) || text((ld.thumbnail as Json | undefined)?.url);
    video.channel = text(ld.author) || text((ld.author as Json | undefined)?.name);
  }
  if (ref.provider === "youtube") {
    Object.assign(
      video,
      readYouTubeDom(doc),
      detailsFromPlayer(inlineJson(doc, "ytInitialPlayerResponse"), ref.id),
    );
    const data = inlineJson(doc, "ytInitialData");
    if (data && dataVideoId(data) === ref.id) video.chapters = chaptersFromData(data);
  }
  if (!video.title) return null;
  if (video.live) video.duration = null;
  return video;
}

type Json = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const first = (value: unknown): string => text(Array.isArray(value) ? value[0] : value);

function videoObject(jsonLd: unknown[], { id, provider }: VideoRef): Json | null {
  const videos = jsonLd.filter(
    (v): v is Json => !!v && typeof v === "object" && (v as Json)["@type"] === "VideoObject",
  );
  const own = videos.filter((v) =>
    [v["@id"], v.url, v.embedUrl].some((u) => typeof u === "string" && u.includes(id)),
  );
  // YouTube's page carries a second VideoObject (about a comment) without the description, and
  // keeps the first video's after navigating in place.
  if (provider === "youtube") return own.find((v) => v.description) ?? null;
  return own[0] ?? videos[0] ?? null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  bull: "•",
  hellip: "…",
  mdash: "—",
  ndash: "–",
};

// Vimeo's JSON-LD holds its text HTML-escaped ("We&rsquo;re").
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

// ISO 8601 durations ("PT1H2M3S") → seconds.
export function isoSeconds(value: string): number | null {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
  if (!match || value === "P" || value === "PT") return null;
  const [, d, h, m, s] = match.map((x) => Number(x ?? 0));
  const seconds = Math.round(d! * 86400 + h! * 3600 + m! * 60 + s!);
  return seconds > 0 ? seconds : null;
}

// What the watch page shows, for when its inline data is about an earlier video (YouTube
// navigates in place and leaves the first page's scripts behind).
function readYouTubeDom(doc: Document): Partial<VideoData> {
  const out: Partial<VideoData> = {};
  const read = (selector: string) => doc.querySelector(selector)?.textContent?.trim() ?? "";
  const title = read("ytd-watch-metadata h1");
  if (title) out.title = title;
  const channel = read("ytd-watch-metadata ytd-channel-name a") || read("#owner #channel-name a");
  if (channel) out.channel = channel;
  const description = read("ytd-watch-metadata #description-inline-expander yt-attributed-string");
  if (description) out.description = description.replace(/\s*(Show less|…more)\s*$/i, "");
  return out;
}

// A global the watch page assigns in an inline script (`var ytInitialData = {...};`), parsed
// from the script's text: the reader runs in its own world and can't see the page's variables.
export function inlineJson(doc: Document, name: string): unknown {
  for (const script of doc.querySelectorAll("script:not([src])")) {
    const source = script.textContent ?? "";
    const at = source.indexOf(`${name} = {`);
    if (at === -1) continue;
    const start = source.indexOf("{", at);
    let depth = 0;
    let inString = false;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// The player API answers with captions that the page's own inline tracks no longer give without
// a proof-of-origin token; the iOS client's are plain. Android's is the fallback. English names
// for tracks, which originalLanguage reads ("Japanese original").
const PLAYER_CLIENTS = [
  { clientName: "IOS", clientVersion: "20.10.3", hl: "en" },
  { clientName: "ANDROID", clientVersion: "20.10.38", hl: "en" },
];

export async function fetchVideoExtras(
  href: string,
  timeoutMs = 6000,
): Promise<VideoExtras | null> {
  const ref = parseVideoUrl(href);
  const origin = location.origin;
  // Same origin only: the requests are YouTube's own, made from the YouTube tab.
  if (ref?.provider !== "youtube" || !/(^|\.)youtube\.com$/.test(location.hostname)) return null;
  const signal = AbortSignal.timeout(timeoutMs);
  const init = { credentials: "omit", signal } as const;
  let details: Partial<VideoData> = {};
  let hasTrack = false;
  let hasNone = false;
  for (const client of PLAYER_CLIENTS) {
    try {
      const response = await fetch(`${origin}/youtubei/v1/player?prettyPrint=false`, {
        ...init,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: { client }, videoId: ref.id }),
      });
      if (!response.ok) continue;
      const player: unknown = await response.json();
      const own = detailsFromPlayer(player, ref.id);
      if (!own) continue;
      details = own;
      if (details.live) return { details, transcript: null };
      const track = pickCaptionTrack(player);
      if (!track) {
        hasNone = true;
        continue;
      }
      hasTrack = true;
      const url = new URL(track.baseUrl, origin);
      if (!/(^|\.)youtube\.com$/.test(url.hostname)) continue;
      url.protocol = location.protocol;
      url.host = location.host;
      url.searchParams.set("fmt", "json3");
      const captions = await fetch(url, init);
      if (!captions.ok) continue;
      const body = await captions.text();
      const transcript = body ? transcriptOf(track, cuesFromJson3(JSON.parse(body))) : null;
      if (transcript) return { details, transcript };
    } catch {
      if (signal.aborted) break;
    }
  }
  return { details, transcript: null, transcriptFailed: hasTrack || !hasNone };
}
