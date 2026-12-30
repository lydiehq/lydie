import { describe, expect, it } from "bun:test";

import { CAPTURE_MARKDOWN_MAX } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";

import type { PageData } from "../page/extract.ts";
import type { Cue, VideoData } from "../page/video.ts";
import { buildClip, typesFor } from "./build.ts";
import {
  chaptersFromDescription,
  formatClock,
  timestampUrl,
  transcriptParagraphs,
  videoMarkdown,
  wantsTranscript,
  withVideoExtras,
} from "./video.ts";

const ID = "aircAruvnKk";
// Parsing takes time by the word: long ones fill a clip with fewer.
const WORD = "antidisestablishmentarianism ";
const at = (t: number) => `https://www.youtube.com/watch?v=${ID}&t=${t}s`;

function video(over: Partial<VideoData> = {}): VideoData {
  return {
    provider: "youtube",
    id: ID,
    short: false,
    url: `https://www.youtube.com/watch?v=${ID}`,
    title: "But what is a neural network?",
    channel: "3Blue1Brown",
    published: "2017-10-05T08:11:25-07:00",
    duration: 1120,
    thumbnail: `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
    description: "",
    chapters: [],
    live: false,
    transcript: null,
    ...over,
  };
}

function page(v: VideoData | null, over: Partial<PageData> = {}): PageData {
  return {
    url: `https://www.youtube.com/watch?v=${ID}&list=PL1&t=42s`,
    title: "But what is a neural network? - YouTube",
    site: "YouTube",
    author: "3Blue1Brown",
    published: "2017-10-05",
    description: "What are the neurons?",
    image: "",
    contentHtml: "<p>What are the neurons?</p>",
    wordCount: 400,
    partial: false,
    selectionHtml: "",
    jsonLd: [],
    video: v,
    ...over,
  };
}

const cues = (...list: [number, string][]): Cue[] => list.map(([start, text]) => ({ start, text }));

describe("times", () => {
  it("writes times the way YouTube does, and links to them", () => {
    expect(formatClock(7)).toBe("0:07");
    expect(formatClock(1120.6)).toBe("18:40");
    expect(formatClock(3723)).toBe("1:02:03");
    expect(timestampUrl(video(), 754.9)).toBe(at(754));
    const vimeo = video({ provider: "vimeo", id: "1", url: "https://vimeo.com/1" });
    expect(timestampUrl(vimeo, 90)).toBe("https://vimeo.com/1#t=90s");
  });
});

describe("chapters", () => {
  it("are a description's timestamps when they start at 0:00, three or more in order", () => {
    const description =
      "Timeline:\n0:00 - Intro\n(1:07) Preview\n- 2:42 | Neurons\n\nCorrection 14:45 - k";
    expect(chaptersFromDescription(description)).toEqual([
      { start: 0, title: "Intro" },
      { start: 67, title: "Preview" },
      { start: 162, title: "Neurons" },
    ]);
    expect(chaptersFromDescription("1:00 a\n2:00 b\n3:00 c")).toEqual([]);
    expect(chaptersFromDescription("0:00 a\n2:00 b")).toEqual([]);
  });
});

describe("videoMarkdown", () => {
  it("is the linked thumbnail, the description, the chapters and the transcript", () => {
    const markdown = videoMarkdown(
      video({
        description: [
          "What are the neurons?",
          "Help fund future projects: https://www.patreon.com/3blue1brown",
          "Written form: https://www.3blue1brown.com/topics/neural-networks.",
          "",
          "Thanks to @fpgro for the German. Fixed at 14:45, not 99:00.",
          "#math #deeplearning",
          "",
          "-----------------",
          "Timeline:",
          "0:00 - Introduction example",
          "1:07 - Series preview",
          "2:42 - What are neurons?",
          "",
          "Music by Vincent Rubinetti.",
          "Listen on Spotify:",
          "https://open.spotify.com/album/1d",
          "",
          "More videos:",
          "https://youtu.be/i8D90DkCLhI",
          "https://youtu.be/bxe2T-V8XRs",
          "",
          "OUR CHANNELS",
          "▀▀▀▀▀▀▀▀▀▀",
          "",
          "Big *stars* and [brackets]",
        ].join("\n"),
        transcript: {
          language: "en",
          label: "English",
          generated: false,
          cues: cues(
            [4.2, "This is a 3."],
            [6, "It's sloppily written."],
            [67.5, "[Music]"],
            [68, "Unless you've been living under a rock."],
            [170, "As the name suggests."],
          ),
        },
      }),
    );
    expect(markdown).toBe(
      [
        `[![But what is a neural network?](https://i.ytimg.com/vi/${ID}/maxresdefault.jpg)](https://www.youtube.com/watch?v=${ID})`,
        "What are the neurons?",
        "- Help fund future projects: https://www.patreon.com/3blue1brown\n" +
          "- Written form: https://www.3blue1brown.com/topics/neural-networks.",
        `Thanks to [@fpgro](https://www.youtube.com/@fpgro) for the German. Fixed at [14:45](${at(885)}), not 99:00.`,
        "---",
        "Music by Vincent Rubinetti.",
        "Listen on Spotify: https://open.spotify.com/album/1d",
        "More videos:",
        "- https://youtu.be/i8D90DkCLhI\n- https://youtu.be/bxe2T-V8XRs",
        "**OUR CHANNELS**",
        "Big \\*stars\\* and \\[brackets]",
        "## Chapters",
        `- [0:00](${at(0)}) Introduction example\n` +
          `- [1:07](${at(67)}) Series preview\n` +
          `- [2:42](${at(162)}) What are neurons?`,
        "## Transcript",
        "### Introduction example",
        `[0:04](${at(4)}) This is a 3. It's sloppily written.`,
        "### Series preview",
        `[1:08](${at(68)}) Unless you've been living under a rock.`,
        "### What are neurons?",
        `[2:50](${at(170)}) As the name suggests.\n`,
      ].join("\n\n"),
    );
  });

  it("marks generated captions, and leaves the transcript out when there is none", () => {
    const generated = videoMarkdown(
      video({
        transcript: { language: "da", label: "Danish", generated: true, cues: cues([0, "Hej"]) },
      }),
    );
    expect(generated).toContain("## Transcript\n\n*Auto-generated captions (Danish)*\n\n");
    const none = videoMarkdown(video({ description: "Just this." }));
    expect(none).not.toContain("Transcript");
    expect(none).toEndWith("Just this.\n");
  });

  it("makes a list of bullets that lost their line breaks", () => {
    const markdown = videoMarkdown(
      video({ thumbnail: "x.jpg", description: "New: • Fast • Small" }),
    );
    expect(markdown).toContain("New:\n\n- Fast\n- Small\n");
  });

  it("falls back to YouTube's standard thumbnail", () => {
    expect(videoMarkdown(video({ thumbnail: "" }))).toStartWith(
      `[![But what is a neural network?](https://i.ytimg.com/vi/${ID}/hqdefault.jpg)]`,
    );
  });

  it("cuts a transcript that would not fit in a capture, and says where", () => {
    const sentence = `A sentence that fills a paragraph of its own, ${WORD.repeat(30)}to its end.`;
    const long = Array.from({ length: 250 }, (_, i) => ({ start: i * 30, text: sentence }));
    const markdown = videoMarkdown(
      video({
        duration: 7500,
        transcript: { language: "en", label: "English", generated: false, cues: long },
      }),
    );
    expect(markdown.length).toBeLessThanOrEqual(CAPTURE_MARKDOWN_MAX);
    expect(markdown).toMatch(
      /\*The transcript stops at \d+:\d\d:\d\d: the rest is longer than a clip can hold\.\*\n$/,
    );
  });
});

describe("a description longer than a clip", () => {
  it("is cut, with the link to the video", () => {
    const markdown = videoMarkdown(video({ description: WORD.repeat(7_500) }));
    expect(markdown.length).toBeLessThanOrEqual(CAPTURE_MARKDOWN_MAX);
    expect(markdown).toContain(WORD.repeat(2));
    expect(markdown.trimEnd().split("\n").at(-1)).toContain(
      `[on the page](https://www.youtube.com/watch?v=${ID})`,
    );
  });
});

describe("transcriptParagraphs", () => {
  it("groups sentences into paragraphs of a few, at sentence ends", () => {
    const sentence = "This sentence has a fair number of words in it, to fill the paragraph.";
    const list = Array.from({ length: 8 }, (_, i) => ({ start: i * 4, text: sentence }));
    const paragraphs = transcriptParagraphs(list, []);
    expect(paragraphs.map((p) => p.start)).toEqual([0, 16]);
    expect(paragraphs[0]?.text).toBe(Array(4).fill(sentence).join(" "));
  });

  it("starts a paragraph for a new speaker and drops sound cues", () => {
    const paragraphs = transcriptParagraphs(
      cues([0, ">> Is it on?"], [2, "♪ ♪"], [3, ">> It is. [Applause]"], [5, "[ __ ] okay"]),
      [],
    );
    expect(paragraphs).toEqual([
      { start: 0, text: "Is it on?" },
      { start: 3, text: "It is. [ __ ] okay" },
    ]);
  });

  it("joins CJK cues without spaces", () => {
    const paragraphs = transcriptParagraphs(
      cues([0, "宇宙は誕生した。"], [2, "そこから星が"], [3, "生まれた。"]),
      [],
    );
    expect(paragraphs).toEqual([{ start: 0, text: "宇宙は誕生した。そこから星が生まれた。" }]);
  });

  it("breaks unpunctuated speech recognition before a capital", () => {
    const words = "og så snakker vi lidt videre om det her emne som er rigtig spændende at høre om";
    const list = [
      ...Array.from({ length: 4 }, (_, i) => ({ start: i * 3, text: words })),
      { start: 12, text: `Jamen ${words}` },
    ];
    expect(transcriptParagraphs(list, []).map((p) => p.start)).toEqual([0, 12]);
  });
});

describe("a video page", () => {
  it("offers video first and never article", () => {
    expect(typesFor(page(video()))).toEqual(["video", "bookmark"]);
    expect(typesFor(page(video(), { selectionHtml: "<p>x</p>" }))).toEqual([
      "video",
      "selection",
      "bookmark",
    ]);
  });

  it("saves the video's own link and properties", () => {
    const clip = buildClip(page(video()), "video", htmlToMarkdown);
    expect(clip).toMatchObject({
      type: "video",
      title: "But what is a neural network?",
      url: `https://www.youtube.com/watch?v=${ID}`,
      properties: {
        Site: "YouTube",
        Author: "3Blue1Brown",
        Published: "2017-10-05",
        Duration: "18:40",
      },
    });
    expect(Object.keys(clip.properties)).toEqual(["Site", "Author", "Published", "Duration"]);
    expect(buildClip(page(video()), "bookmark", htmlToMarkdown).url).toBe(clip.url);
    const live = buildClip(page(video({ live: true, duration: null })), "video", htmlToMarkdown);
    expect(live.properties.Duration).toBeUndefined();
  });

  it("takes the transcript and details the tab fetched, keeping the page's thumbnail", () => {
    const before = page(video({ description: "" }));
    expect(wantsTranscript(before)).toBe(true);
    expect(wantsTranscript(page(video({ live: true })))).toBe(false);
    expect(wantsTranscript(page(null))).toBe(false);
    const transcript = {
      language: "en",
      label: "English",
      generated: false,
      cues: cues([0, "Hi."]),
    };
    const after = withVideoExtras(before, {
      details: {
        description: "From the player",
        thumbnail: "https://i.ytimg.com/vi/x/sddefault.jpg",
      },
      transcript,
    });
    expect(after.video).toMatchObject({
      description: "From the player",
      thumbnail: `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
      transcript,
    });
  });

  it("tells a transcript that couldn't be fetched from a video without one", () => {
    const before = page(video());
    const none = { details: {}, transcript: null };
    expect(withVideoExtras(before, none).video?.transcriptFailed).toBeUndefined();
    const failed = withVideoExtras(before, { ...none, transcriptFailed: true });
    expect(failed.video?.transcriptFailed).toBe(true);
    expect(withVideoExtras(before, null).video?.transcriptFailed).toBe(true);
  });
});
