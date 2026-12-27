// YouTube's own data, as the watch page and its player API return it: which video a URL is, its
// details, chapters and caption tracks. Pure, so the page reader and the tests share it.
import type { Chapter, Cue, Transcript, VideoData } from "./video.ts";

type Json = Record<string, unknown>;

export type VideoRef = {
  provider: "youtube" | "vimeo";
  id: string;
  short: boolean;
  // The video's own address, without playlists, start times or tracking.
  url: string;
};

const YOUTUBE_ID = /^[\w-]{11}$/;

export function parseVideoUrl(href: string): VideoRef | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  const path = url.pathname.split("/").filter(Boolean);
  const youtube = (id: string | undefined, short = false): VideoRef | null =>
    id && YOUTUBE_ID.test(id)
      ? {
          provider: "youtube",
          id,
          short,
          url: short
            ? `https://www.youtube.com/shorts/${id}`
            : `https://www.youtube.com/watch?v=${id}`,
        }
      : null;
  if (host === "youtu.be") return youtube(path[0]);
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (path[0] === "watch") return youtube(url.searchParams.get("v") ?? undefined);
    if (path[0] === "shorts") return youtube(path[1], true);
    if (path[0] === "embed" || path[0] === "live" || path[0] === "v") return youtube(path[1]);
    return null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const id = (host === "player.vimeo.com" ? path[1] : path.find((p) => /^\d+$/.test(p))) ?? "";
    return /^\d+$/.test(id)
      ? { provider: "vimeo", id, short: false, url: `https://vimeo.com/${id}` }
      : null;
  }
  return null;
}

const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

// YouTube's text objects: { simpleText } or { runs: [{ text }] }.
export function textOf(value: unknown): string {
  const v = obj(value);
  return (
    str(v.simpleText) ||
    arr(v.runs)
      .map((run) => str(obj(run).text))
      .join("")
  );
}

// The largest thumbnail listed, preferring JPEG over WebP at the same size.
export function largestThumbnail(list: unknown): string {
  let best = { url: "", area: -1 };
  for (const item of arr(list)) {
    const t = obj(item);
    const url = str(t.url);
    if (!url) continue;
    const area = (Number(t.width) || 0) * (Number(t.height) || 0) - (/webp/.test(url) ? 1 : 0);
    if (area > best.area) best = { url, area };
  }
  return best.url;
}

// The parts of VideoData a player response knows, for the video it is about (else null: after
// in-app navigation the page's inline response is still the first video's).
export function detailsFromPlayer(player: unknown, id: string): Partial<VideoData> | null {
  const p = obj(player);
  const details = obj(p.videoDetails);
  const micro = obj(obj(p.microformat).playerMicroformatRenderer);
  if (str(details.videoId) !== id && str(micro.externalVideoId) !== id) return null;
  const out: Partial<VideoData> = {};
  const title = str(details.title) || textOf(micro.title);
  if (title) out.title = title;
  const channel = str(details.author) || str(micro.ownerChannelName);
  if (channel) out.channel = channel;
  const published = str(micro.publishDate) || str(micro.uploadDate);
  if (published) out.published = published;
  const seconds = Number(details.lengthSeconds ?? micro.lengthSeconds);
  if (seconds > 0) out.duration = seconds;
  const description = str(details.shortDescription) || textOf(micro.description);
  if (description) out.description = description;
  const thumbnail =
    largestThumbnail(obj(micro.thumbnail).thumbnails) ||
    largestThumbnail(obj(details.thumbnail).thumbnails);
  if (thumbnail) out.thumbnail = thumbnail;
  const live = obj(micro.liveBroadcastDetails);
  if (details.isLive === true || details.isUpcoming === true || live.isLiveNow === true) {
    out.live = true;
  }
  return out;
}

// Chapters from the watch page's data: the creator's (or YouTube's automatic) chapters on the
// player bar, else the "key moments" panel.
export function chaptersFromData(data: unknown): Chapter[] {
  const bar = obj(
    obj(obj(obj(obj(obj(data).playerOverlays).playerOverlayRenderer).decoratedPlayerBarRenderer))
      .decoratedPlayerBarRenderer,
  );
  const markers = arr(obj(obj(bar.playerBar).multiMarkersPlayerBarRenderer).markersMap);
  for (const marker of markers) {
    const chapters = arr(obj(obj(marker).value).chapters)
      .map((c) => obj(obj(c).chapterRenderer))
      .map((c) => ({ start: Number(c.timeRangeStartMillis) / 1000, title: textOf(c.title).trim() }))
      .filter((c) => c.title && Number.isFinite(c.start));
    if (chapters.length) return chapters;
  }
  for (const panel of arr(obj(data).engagementPanels)) {
    const content = obj(obj(obj(panel).engagementPanelSectionListRenderer).content);
    const items = arr(obj(content.macroMarkersListRenderer).contents)
      .map((item) => obj(obj(item).macroMarkersListItemRenderer))
      .map((item) => ({
        start: parseClock(textOf(item.timeDescription)) ?? NaN,
        title: textOf(item.title).trim(),
      }))
      .filter((c) => c.title && Number.isFinite(c.start));
    if (items.length) return items;
  }
  return [];
}

// "1:02:03" → 3723; anything else → null.
export function parseClock(value: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, h, m, s] = match;
  if (Number(s) > 59 || (h !== undefined && Number(m) > 59)) return null;
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s);
}

export function dataVideoId(data: unknown): string {
  const d = obj(data);
  return (
    str(obj(obj(d.currentVideoEndpoint).watchEndpoint).videoId) ||
    str(obj(obj(d.endpoint).watchEndpoint).videoId)
  );
}

export type CaptionTrack = {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  name?: unknown;
};

const base = (code: string) => code.toLowerCase().split(/[-_]/)[0] ?? "";
const isAsr = (track: CaptionTrack) => track.kind === "asr";

// The language the video is spoken in, from its audio tracks: YouTube names the original one
// ("Japanese original") and flags the dubs it made. With a single audio track, null.
export function originalLanguage(player: unknown): string | null {
  const formats = arr(obj(obj(player).streamingData).adaptiveFormats);
  const tracks = formats.map((f) => obj(obj(f).audioTrack)).filter((t) => str(t.id));
  const original =
    tracks.find((t) => /\boriginal\b/i.test(str(t.displayName))) ??
    (() => {
      const own = tracks.filter((t) => t.isAutoDubbed !== true);
      return new Set(own.map((t) => str(t.id))).size === 1 ? own[0] : undefined;
    })();
  return original ? (str(original.id).split(".")[0] ?? null) : null;
}

// The transcript in the language the video is spoken in (the complaint about other clippers:
// English captions for a video that isn't in English). Its original audio says which; else the
// single auto-generated track, since speech recognition runs on the original audio; else the
// track YouTube itself would show. A track someone wrote wins over the generated one. Translations
// YouTube makes on the fly (`tlang`) are never asked for.
export function pickCaptionTrack(player: unknown): CaptionTrack | null {
  const renderer = obj(obj(obj(player).captions).playerCaptionsTracklistRenderer);
  const tracks = arr(renderer.captionTracks)
    .map(obj)
    .filter((t) => str(t.baseUrl) && str(t.languageCode)) as unknown as CaptionTrack[];
  if (!tracks.length) return null;
  const manual = tracks.filter((t) => !isAsr(t));
  const asr = tracks.filter(isAsr);
  const audio = arr(renderer.audioTracks).map(obj);
  const defaultIndex = [
    audio[Number(renderer.defaultAudioTrackIndex)]?.defaultCaptionTrackIndex,
    renderer.defaultCaptionTrackIndex,
  ].find((i) => typeof i === "number" && tracks[i]);
  const fallback = typeof defaultIndex === "number" ? tracks[defaultIndex] : undefined;
  const spoken =
    originalLanguage(player) ?? (asr.length === 1 ? asr[0]!.languageCode : fallback?.languageCode);
  if (spoken) {
    const found =
      manual.find((t) => t.languageCode === spoken) ??
      manual.find((t) => base(t.languageCode) === base(spoken)) ??
      asr.find((t) => base(t.languageCode) === base(spoken));
    if (found) return found;
  }
  return fallback ?? manual[0] ?? asr[0] ?? null;
}

// YouTube's json3 caption format: events with a start time and text segments.
export function cuesFromJson3(json: unknown): Cue[] {
  const cues: Cue[] = [];
  for (const event of arr(obj(json).events)) {
    const e = obj(event);
    const text = arr(e.segs)
      .map((s) => str(obj(s).utf8))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    const start = Number(e.tStartMs) / 1000;
    if (text && Number.isFinite(start)) cues.push({ start, text });
  }
  return cues;
}

export function transcriptOf(track: CaptionTrack, cues: Cue[]): Transcript | null {
  if (!cues.length) return null;
  return {
    language: track.languageCode,
    label: textOf(track.name).replace(/\s*\(auto-generated\)$/i, "") || track.languageCode,
    generated: isAsr(track),
    cues,
  };
}
