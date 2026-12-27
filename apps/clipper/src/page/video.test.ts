import { afterEach, describe, expect, it } from "bun:test";

import { readJsonLd } from "./extract.ts";
import { decodeEntities, fetchVideoExtras, inlineJson, isoSeconds, readVideo } from "./video.ts";

const ID = "aircAruvnKk";

function doc(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html") as unknown as Document;
}

const playerScript = (videoId: string, title: string) =>
  `<script>var ytInitialPlayerResponse = ${JSON.stringify({
    videoDetails: {
      videoId,
      title,
      author: "3Blue1Brown",
      lengthSeconds: "1120",
      shortDescription: "Line one {with braces}\nhttps://example.com",
    },
    microformat: { playerMicroformatRenderer: { publishDate: "2017-10-05T08:11:25-07:00" } },
  })};var meta = {};</script>`;

const ld = (videoId: string) =>
  `<script type="application/ld+json">${JSON.stringify({
    "@type": "VideoObject",
    "@id": `https://www.youtube.com/watch?v=${videoId}`,
    name: "From JSON-LD",
    description: "JSON-LD description",
    uploadDate: "2017-10-05T08:11:25-07:00",
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
    duration: "PT18M40S",
  })}</script>`;

function read(html: string, href: string) {
  const d = doc(html);
  return readVideo(d, href, readJsonLd(d));
}

describe("readVideo", () => {
  it("reads a watch page's own data", () => {
    const video = read(
      `<html><head>${ld(ID)}</head><body>${playerScript(ID, "But what is a neural network?")}</body></html>`,
      `https://www.youtube.com/watch?v=${ID}&t=42s`,
    );
    expect(video).toEqual({
      provider: "youtube",
      id: ID,
      short: false,
      url: `https://www.youtube.com/watch?v=${ID}`,
      title: "But what is a neural network?",
      channel: "3Blue1Brown",
      published: "2017-10-05T08:11:25-07:00",
      duration: 1120,
      thumbnail: `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
      description: "Line one {with braces}\nhttps://example.com",
      chapters: [],
      live: false,
      transcript: null,
    });
  });

  it("ignores data the page kept from the video before an in-place navigation", () => {
    const other = "kYB8IZa5AuE";
    const video = read(
      `<html><head>${ld(ID)}</head><body>
        <ytd-watch-metadata><h1> Linear transformations </h1>
        <ytd-channel-name><a href="/@3blue1brown">3Blue1Brown</a></ytd-channel-name>
        <div id="description-inline-expander"><yt-attributed-string>Quite possibly the most important idea …more</yt-attributed-string></div>
        </ytd-watch-metadata>
        ${playerScript(ID, "But what is a neural network?")}</body></html>`,
      `https://www.youtube.com/watch?v=${other}`,
    );
    expect(video).toMatchObject({
      id: other,
      title: "Linear transformations",
      channel: "3Blue1Brown",
      description: "Quite possibly the most important idea",
      duration: null,
      thumbnail: "",
    });
  });

  it("reads a Vimeo video from its JSON-LD", () => {
    const video = read(
      `<script type="application/ld+json">${JSON.stringify([
        {
          "@type": "VideoObject",
          name: "The Mountain",
          description: "Shot in Tenerife.",
          duration: "PT3M10S",
          uploadDate: "2011-07-04",
          thumbnailUrl: ["https://i.vimeocdn.com/video/1.jpg"],
          author: { "@type": "Person", name: "TSO Photography" },
        },
      ])}</script>`,
      "https://vimeo.com/22439234",
    );
    expect(video).toMatchObject({
      provider: "vimeo",
      title: "The Mountain",
      channel: "TSO Photography",
      duration: 190,
      thumbnail: "https://i.vimeocdn.com/video/1.jpg",
    });
  });

  it("is null for other pages, and for a video page with nothing to read", () => {
    expect(read("<p>Hi</p>", "https://example.com/")).toBeNull();
    expect(read("<p>Hi</p>", `https://www.youtube.com/watch?v=${ID}`)).toBeNull();
  });
});

describe("fetchVideoExtras", () => {
  const realFetch = globalThis.fetch;
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void } };
  const href = `https://www.youtube.com/watch?v=${ID}`;
  afterEach(() => {
    globalThis.fetch = realFetch;
    happyDOM.setURL("about:blank");
  });

  const track = { baseUrl: "https://www.youtube.com/api/timedtext?v=x", languageCode: "en" };
  const player = (videoId: string, captionTracks: unknown[]) =>
    Response.json({
      videoDetails: { videoId, title: "T" },
      captions: { playerCaptionsTracklistRenderer: { captionTracks } },
    });
  function answer(playerResponse: () => Response, captions: () => Response) {
    happyDOM.setURL(href);
    globalThis.fetch = (async (url: string | URL) =>
      String(url).includes("/player") ? playerResponse() : captions()) as unknown as typeof fetch;
  }
  const spoken = () => Response.json({ events: [{ tStartMs: 0, segs: [{ utf8: "Hi" }] }] });

  it("reads the video's transcript", async () => {
    answer(() => player(ID, [track]), spoken);
    const extras = await fetchVideoExtras(href);
    expect(extras?.transcript?.cues).toEqual([{ start: 0, text: "Hi" }]);
    expect(extras?.transcriptFailed).toBeUndefined();
  });

  it("takes nothing from a response about another video", async () => {
    answer(() => player("kYB8IZa5AuE", [track]), spoken);
    expect(await fetchVideoExtras(href)).toEqual({
      details: {},
      transcript: null,
      transcriptFailed: true,
    });
  });

  it("tells a failed request from a video without captions", async () => {
    answer(
      () => player(ID, [track]),
      () => new Response(null, { status: 429 }),
    );
    expect((await fetchVideoExtras(href))?.transcriptFailed).toBe(true);
    answer(() => player(ID, []), spoken);
    expect((await fetchVideoExtras(href))?.transcriptFailed).toBe(false);
  });
});

describe("helpers", () => {
  it("decodes the HTML entities Vimeo leaves in its JSON-LD", () => {
    expect(decodeEntities("We&rsquo;re &bull; &amp;&#39;&#x263A;&nope;")).toBe("We’re • &'☺&nope;");
  });

  it("reads ISO 8601 durations", () => {
    expect(isoSeconds("PT18M40S")).toBe(1120);
    expect(isoSeconds("PT1H2M3S")).toBe(3723);
    expect(isoSeconds("P0D")).toBeNull();
    expect(isoSeconds("18:40")).toBeNull();
  });

  it("reads an inline script's object, braces in strings and all", () => {
    const d = doc(
      `<script>window.x = 1; var ytInitialData = {"a":"}{\\"","b":{"c":[1]}};</script>`,
    );
    expect(inlineJson(d, "ytInitialData")).toEqual({ a: '}{"', b: { c: [1] } });
    expect(inlineJson(d, "missing")).toBeNull();
  });
});
