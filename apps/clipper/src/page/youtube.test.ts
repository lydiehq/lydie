import { describe, expect, it } from "bun:test";

import {
  chaptersFromData,
  cuesFromJson3,
  detailsFromPlayer,
  largestThumbnail,
  originalLanguage,
  parseClock,
  parseVideoUrl,
  pickCaptionTrack,
  transcriptOf,
} from "./youtube.ts";

const ID = "aircAruvnKk";
const WATCH = `https://www.youtube.com/watch?v=${ID}`;

describe("parseVideoUrl", () => {
  it("keeps only the video from watch, youtu.be, embed and live links", () => {
    for (const href of [
      `https://www.youtube.com/watch?v=${ID}&list=PLZHQ&index=2&t=42s&pp=iAQB&feature=share`,
      `https://m.youtube.com/watch?si=abc&v=${ID}`,
      `https://music.youtube.com/watch?v=${ID}`,
      `https://youtu.be/${ID}?si=AbCdEf123&t=120`,
      `https://www.youtube-nocookie.com/embed/${ID}?start=10`,
      `https://www.youtube.com/embed/${ID}`,
      `https://www.youtube.com/live/${ID}?feature=share`,
    ]) {
      expect(parseVideoUrl(href)).toEqual({
        provider: "youtube",
        id: ID,
        short: false,
        url: WATCH,
      });
    }
  });

  it("keeps a Short a Short", () => {
    expect(parseVideoUrl("https://youtube.com/shorts/C74gBo4DI6U?feature=share")).toEqual({
      provider: "youtube",
      id: "C74gBo4DI6U",
      short: true,
      url: "https://www.youtube.com/shorts/C74gBo4DI6U",
    });
  });

  it("reads Vimeo videos", () => {
    const vimeo = {
      provider: "vimeo",
      id: "76979871",
      short: false,
      url: "https://vimeo.com/76979871",
    } as const;
    expect(parseVideoUrl("https://vimeo.com/76979871?share=copy")).toEqual(vimeo);
    expect(parseVideoUrl("https://vimeo.com/channels/staffpicks/76979871")).toEqual(vimeo);
    expect(parseVideoUrl("https://player.vimeo.com/video/76979871")).toEqual(vimeo);
  });

  it("is null for pages that aren't one video", () => {
    for (const href of [
      "https://www.youtube.com/",
      "https://www.youtube.com/@3blue1brown",
      "https://www.youtube.com/playlist?list=PLZHQ",
      "https://www.youtube.com/watch?v=short",
      "https://vimeo.com/channels/staffpicks",
      "https://example.com/watch?v=aircAruvnKk",
      "not a url",
    ]) {
      expect(parseVideoUrl(href)).toBeNull();
    }
  });
});

describe("parseClock", () => {
  it("reads m:ss and h:mm:ss", () => {
    expect(parseClock("0:00")).toBe(0);
    expect(parseClock("12:34")).toBe(754);
    expect(parseClock("1:02:03")).toBe(3723);
    expect(parseClock("1:75")).toBeNull();
    expect(parseClock("12")).toBeNull();
  });
});

const track = (languageCode: string, kind?: string, name = languageCode) => ({
  baseUrl: `https://www.youtube.com/api/timedtext?v=${ID}&lang=${languageCode}${kind ? "&kind=asr" : ""}`,
  languageCode,
  ...(kind ? { kind } : {}),
  name: { runs: [{ text: kind ? `${name} (auto-generated)` : name }] },
});

const player = (tracks: object[], more: Record<string, unknown> = {}, audio: object[] = []) => ({
  captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks, ...more } },
  streamingData: { adaptiveFormats: audio.map((audioTrack) => ({ audioTrack })) },
});

describe("pickCaptionTrack", () => {
  it("takes the original audio's language over an auto-dub's", () => {
    const tracks = [track("en", "asr", "English"), track("ja", "asr", "Japanese")];
    const audio = [
      { id: "en-US.10", displayName: "English (US)", isAutoDubbed: true, audioIsDefault: true },
      { id: "ja.4", displayName: "Japanese original" },
    ];
    expect(originalLanguage(player(tracks, {}, audio))).toBe("ja");
    expect(pickCaptionTrack(player(tracks, {}, audio))?.languageCode).toBe("ja");
  });

  it("takes the spoken language (the one generated track) over YouTube's default", () => {
    const tracks = [track("en"), track("da"), track("da", "asr")];
    const picked = pickCaptionTrack(player(tracks, { defaultCaptionTrackIndex: 0 }));
    expect(picked).toMatchObject({ languageCode: "da" });
    expect(picked?.kind).toBeUndefined();
  });

  it("prefers captions someone wrote, and falls back to generated ones", () => {
    expect(pickCaptionTrack(player([track("en", "asr"), track("en-GB")]))).toMatchObject({
      languageCode: "en-GB",
    });
    expect(pickCaptionTrack(player([track("de", "asr")]))).toMatchObject({ kind: "asr" });
  });

  it("without a clue, takes the track YouTube would show", () => {
    const tracks = [track("ar"), track("en"), track("fr")];
    expect(pickCaptionTrack(player(tracks, { defaultCaptionTrackIndex: 1 }))?.languageCode).toBe(
      "en",
    );
    expect(pickCaptionTrack(player(tracks))?.languageCode).toBe("ar");
    expect(pickCaptionTrack(player([]))).toBeNull();
    expect(pickCaptionTrack({})).toBeNull();
  });
});

describe("captions", () => {
  it("reads json3 events, joining segments and dropping empty ones", () => {
    const json = {
      events: [
        { tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: "This is" }, { utf8: " a 3." }] },
        { tStartMs: 1200, aAppend: 1, segs: [{ utf8: "\n" }] },
        { tStartMs: 4220, segs: [{ utf8: "It's sloppily\nwritten" }] },
        { tStartMs: 5000 },
      ],
    };
    expect(cuesFromJson3(json)).toEqual([
      { start: 0, text: "This is a 3." },
      { start: 4.22, text: "It's sloppily written" },
    ]);
    expect(cuesFromJson3("nonsense")).toEqual([]);
  });

  it("marks generated transcripts and names the language", () => {
    const cues = [{ start: 0, text: "Hej" }];
    expect(transcriptOf(track("da", "asr", "Danish"), cues)).toEqual({
      language: "da",
      label: "Danish",
      generated: true,
      cues,
    });
    expect(transcriptOf(track("da"), [])).toBeNull();
  });
});

describe("details", () => {
  const response = {
    videoDetails: {
      videoId: ID,
      title: "But what is a neural network?",
      author: "3Blue1Brown",
      lengthSeconds: "1120",
      shortDescription: "What are the neurons?",
      thumbnail: {
        thumbnails: [{ url: "https://i.ytimg.com/vi/x/hqdefault.jpg", width: 480, height: 360 }],
      },
    },
    microformat: {
      playerMicroformatRenderer: {
        publishDate: "2017-10-05T08:11:25-07:00",
        thumbnail: {
          thumbnails: [
            { url: "https://i.ytimg.com/vi/x/maxresdefault.jpg", width: 1280, height: 720 },
          ],
        },
      },
    },
  };

  it("reads a player response about this video, and ignores one about another", () => {
    expect(detailsFromPlayer(response, ID)).toEqual({
      title: "But what is a neural network?",
      channel: "3Blue1Brown",
      published: "2017-10-05T08:11:25-07:00",
      duration: 1120,
      description: "What are the neurons?",
      thumbnail: "https://i.ytimg.com/vi/x/maxresdefault.jpg",
    });
    expect(detailsFromPlayer(response, "kYB8IZa5AuE")).toBeNull();
    const live = { videoDetails: { ...response.videoDetails, isLive: true } };
    expect(detailsFromPlayer(live, ID)?.live).toBe(true);
  });

  it("picks the largest thumbnail, JPEG over WebP", () => {
    expect(
      largestThumbnail([
        { url: "a.jpg", width: 336, height: 188 },
        { url: "b.webp", width: 1920, height: 1080 },
        { url: "c.jpg", width: 1920, height: 1080 },
      ]),
    ).toBe("c.jpg");
    expect(largestThumbnail(undefined)).toBe("");
  });

  it("reads chapters from the player bar, else the key moments", () => {
    const chapter = (title: string, ms: number) => ({
      chapterRenderer: { title: { simpleText: title }, timeRangeStartMillis: ms },
    });
    const bar = {
      playerOverlays: {
        playerOverlayRenderer: {
          decoratedPlayerBarRenderer: {
            decoratedPlayerBarRenderer: {
              playerBar: {
                multiMarkersPlayerBarRenderer: {
                  markersMap: [
                    { key: "ANIMATION_ANNOTATION_MARKERS" },
                    {
                      key: "DESCRIPTION_CHAPTERS",
                      value: { chapters: [chapter("Intro", 0), chapter("Preview", 67000)] },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    };
    expect(chaptersFromData(bar)).toEqual([
      { start: 0, title: "Intro" },
      { start: 67, title: "Preview" },
    ]);
    const moments = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              macroMarkersListRenderer: {
                contents: [
                  {
                    macroMarkersListItemRenderer: {
                      title: { simpleText: "Setup" },
                      timeDescription: { simpleText: "1:02:03" },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    expect(chaptersFromData(moments)).toEqual([{ start: 3723, title: "Setup" }]);
    expect(chaptersFromData(null)).toEqual([]);
  });
});
