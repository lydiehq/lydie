// Exports as Evernote writes them: version 10's order (dates before the body, base64 in lines)
// and the older one (body first), read through windows far smaller than a note.
import { describe, expect, test } from "bun:test";

import { EnexError, readEnex } from "./enex.ts";
import type { EnexNote } from "./enex.ts";

const PICTURE = "A picture, as far as this test goes.\n";
const PICTURE_BASE64 = "QSBwaWN0dXJlLCBhcyBmYXIgYXMgdGhpcyB0ZXN0IGdvZXMuCg==";
const PICTURE_MD5 = "52af3821572b84a5cdd73f56e5781033";
// 5000 bytes, (i * 7 + 3) % 256.
const LONG = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7 + 3) % 256);
const LONG_MD5 = "33d9712cc5eb0bf18a41ed54a908e412";

const lines = (base64: string, width: number) => base64.match(new RegExp(`.{1,${width}}`, "g"))!;

const TRIP = `  <note>
    <title>Trip &amp; plans</title>
    <created>20200528T141404Z</created>
    <updated>20200529T080000Z</updated>
    <tag>travel</tag>
    <tag>2020</tag>
    <note-attributes>
      <author>Maya</author>
      <source-url>https://example.com/?a=1&amp;b=2</source-url>
      <reminder-time>20200601T070000Z</reminder-time>
    </note-attributes>
    <content>
      <![CDATA[<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note><div>A <data value="1">word</data> and </note> in the text</div><en-media hash="${PICTURE_MD5}" type="image/png" /></en-note>      ]]>
    </content>
    <resource>
      <data encoding="base64">
${lines(PICTURE_BASE64, 20).join("\n")}
      </data>
      <mime>image/png</mime>
      <recognition><![CDATA[<recoIndex><item><t w="87">data</t></item></recoIndex>]]></recognition>
      <resource-attributes>
        <file-name>photo.png</file-name>
      </resource-attributes>
    </resource>
    <resource>
      <data encoding="base64">
${lines(Buffer.from(LONG).toString("base64"), 76).join("\r\n")}
      </data>
      <mime>application/octet-stream</mime>
      <alternate-data encoding="base64">AAAA</alternate-data>
    </resource>
    <task>
      <title>Book the train</title>
      <taskStatus>completed</taskStatus>
      <taskGroupNoteLevelID>0bd3793f</taskGroupNoteLevelID>
      <dueDate>20200528T215959Z</dueDate>
      <reminder><created>20200520T221603Z</created></reminder>
    </task>
  </note>`;

const OLD = `<note><title>Old</title><content><![CDATA[<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note><div>No pictures shown</div></en-note>]]></content><created>20181006T092210Z</created><note-attributes><author>Maya</author></note-attributes><resource><data encoding="base64">c2Vjb25kIGZpbGU=</data><mime>text/plain</mime></resource></note>`;

const wrap = (...notes: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd">\n<en-export export-date="20230221T101035Z" application="Evernote" version="10.52.8">\n${notes.join("\n")}\n</en-export>\n`;

async function read(text: string, options = { windowBytes: 64, chunkBytes: 50 }) {
  const notes: EnexNote[] = [];
  for await (const note of readEnex(new Blob([text]), options)) notes.push(note);
  return notes;
}

describe("readEnex", () => {
  test("a note's fields, with its attachments decoded from where they are in the file", async () => {
    const [trip, old] = await read(wrap(TRIP, OLD));

    expect(trip).toMatchObject({
      title: "Trip & plans",
      created: "2020-05-28T14:14:04Z",
      updated: "2020-05-29T08:00:00Z",
      reminder: "2020-06-01T07:00:00Z",
      tags: ["travel", "2020"],
      author: "Maya",
      sourceUrl: "https://example.com/?a=1&b=2",
      tasks: [
        { title: "Book the train", done: true, group: "0bd3793f", due: "2020-05-28T21:59:59Z" },
      ],
    });
    expect(trip!.content).toContain(
      '<div>A <data value="1">word</data> and </note> in the text</div>',
    );
    expect(trip!.resources.map(({ read: _read, ...rest }) => rest)).toEqual([
      { mime: "image/png", fileName: "photo.png", hash: PICTURE_MD5, size: PICTURE.length },
      { mime: "application/octet-stream", fileName: null, hash: LONG_MD5, size: 5000 },
    ]);
    expect(new TextDecoder().decode(await trip!.resources[0]!.read())).toBe(PICTURE);
    expect(await trip!.resources[1]!.read()).toEqual(LONG);

    expect(old).toMatchObject({ title: "Old", created: "2018-10-06T09:22:10Z", updated: null });
    // Nothing in the body names it, so it is not hashed.
    expect(old!.resources[0]).toMatchObject({ mime: "text/plain", hash: null });
    expect(new TextDecoder().decode(await old!.resources[0]!.read())).toBe("second file");
  });

  test("the same through one window", async () => {
    const [trip] = await read(wrap(TRIP), { windowBytes: 1 << 20, chunkBytes: 1 << 20 });
    expect(trip!.resources.map((r) => r.hash)).toEqual([PICTURE_MD5, LONG_MD5]);
    expect(await trip!.resources[1]!.read()).toEqual(LONG);
  });

  test("a file cut off inside a note gives the notes before it, then says so", async () => {
    const text = wrap(OLD, TRIP);
    const notes: string[] = [];
    const reading = (async () => {
      for await (const note of readEnex(
        new Blob([text.slice(0, text.indexOf("<mime>image/png"))]),
      )) {
        notes.push(note.title);
      }
    })();
    await expect(reading).rejects.toBeInstanceOf(EnexError);
    expect(notes).toEqual(["Old"]);
  });

  test("a file that is not an export is refused", async () => {
    await expect(read("<html><body><note>Hello</note></body></html>")).rejects.toBeInstanceOf(
      EnexError,
    );
  });
});
