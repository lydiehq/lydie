// The body transform on ENML as Evernote's exports have it: a `div` per line, nested lists beside
// their item, checkboxes in two generations, code blocks marked by a style.
import { describe, expect, test } from "bun:test";

import { IMPORT_FILE_PREFIX } from "@lydie/plugin-api/import";

import { prepareBody } from "./body.ts";
import type { BodyContext } from "./body.ts";

const PAGE = "aaaaaaaa-0000-7000-8000-000000000001";
const FILE = "aaaaaaaa-0000-7000-8000-000000000003";
const HASH = "42ea2dcbabcc6ef03771109f5d1cc6d2";

function prepare(enml: string, overrides: Partial<BodyContext> = {}) {
  const warnings: string[] = [];
  const out = prepareBody(
    `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${enml}</en-note>`,
    {
      fileOf: (hash) => (hash === HASH ? FILE : null),
      pageOf: (title) => (title === "Plan" ? PAGE : null),
      tasks: [],
      warn: (message) => warnings.push(message),
      ...overrides,
    },
  );
  return { out, warnings };
}

describe("prepareBody", () => {
  test("a div per line is a paragraph, an empty one the space between two", () => {
    const { out } = prepare(
      "<div>One</div><div><br /></div><div>Two<br /></div><div><div>Three</div></div>Four<br/><br/>Five",
    );
    expect(out).toBe("<p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p>");
  });

  test("checklists are task lists, a list written beside its item nested in it", () => {
    const { out } = prepare(
      '<ul style="--en-todo:true;"><li style="--en-checked:false;"><div>A</div></li><ul style="--en-todo:true;"><li style="--en-checked:true;"><div>B</div></li></ul></ul><ul><li><div>C</div></li><li><ol><li><div>D</div></li></ol></li></ul>',
    );
    expect(out).toBe(
      '<ul style="--en-todo:true;" data-type="taskList"><li style="--en-checked:false;" data-type="taskItem" data-checked="false"><p>A</p><ul style="--en-todo:true;" data-type="taskList"><li style="--en-checked:true;" data-type="taskItem" data-checked="true"><p>B</p></li></ul></li></ul>' +
        "<ul><li><p>C</p><ol><li><p>D</p></li></ol></li></ul>",
    );
  });

  test("checkboxes in the text are one task list per run of lines", () => {
    const { out } = prepare(
      '<div><en-todo checked="true"/>Done</div><div><b><en-todo/></b>Open <b>now</b></div><div>After</div><div><en-todo checked="false"/>Later<br/><en-todo checked="true"/>Last</div>',
    );
    expect(out).toBe(
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li><li data-type="taskItem" data-checked="false"><p>Open <b>now</b></p></li></ul>' +
        "<p>After</p>" +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Later</p></li><li data-type="taskItem" data-checked="true"><p>Last</p></li></ul>',
    );
  });

  test("a code block keeps its lines", () => {
    const { out } = prepare(
      '<div style="box-sizing: border-box; padding: 8px;-en-codeblock:true;"><div>fn main() {</div><div>  run(a &lt; b);<br /></div><div><br /></div><div>}</div></div><div style="--en-codeblock:true;--en-syntaxLanguage:python;"><div>pass</div></div>',
    );
    expect(out).toBe(
      '<pre><code>fn main() {\n  run(a &lt; b);\n\n}</code></pre><pre><code class="language-python">pass</code></pre>',
    );
  });

  test("an attachment in the middle of a line is an embed between two paragraphs", () => {
    const { out, warnings } = prepare(
      `<div>Before <a href="https://example.com"><en-media hash="${HASH}" type="image/png" /></a> after</div><div><en-media hash="0000" type="image/png"/></div>`,
    );
    expect(out).toBe(
      `<p>Before </p><div data-type="embed" data-target="${IMPORT_FILE_PREFIX}${FILE}"></div><p> after</p>`,
    );
    expect(warnings).toEqual(["An attachment the note shows is not in the export."]);
  });

  test("highlights are marks, links to notes that are in the import wiki links", () => {
    const { out } = prepare(
      '<div>See <a href="evernote:///view/1/s1/a/a/" style="color: rgb(105, 170, 53);">Plan</a>, <a href="evernote:///view/1/s1/b/b/">Gone</a> and <span style="background-color: rgb(255, 250, 165);-evernote-highlight:true;">this</span></div>',
    );
    expect(out).toBe(
      `<p>See <a data-type="wiki-link" data-target="lydie-import:${PAGE}" data-alias="Plan">Plan</a>, <a href="evernote:///view/1/s1/b/b/">Gone</a> and <mark>this</mark></p>`,
    );
  });

  test("tasks stand where their group's placeholder is, the others at the end", () => {
    const { out } = prepare(
      '<div>Before</div><div style="--en-task-group:true; --en-id:0bd3793f-2bd2;border-radius:3px"><div>Content not supported</div><div>This block is a placeholder for Tasks.</div></div><div>After</div>',
      {
        tasks: [
          { title: "Write", done: true, group: "0bd3793f-2bd2", due: null },
          { title: "Send", done: false, group: "0bd3793f-2bd2", due: "2022-05-28T21:59:59Z" },
          { title: "Elsewhere", done: false, group: "ffff", due: null },
        ],
      },
    );
    expect(out).toBe(
      "<p>Before</p>" +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Write</p></li><li data-type="taskItem" data-checked="false"><p>Send (due 2022-05-28)</p></li></ul>' +
        "<p>After</p>" +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Elsewhere</p></li></ul>',
    );
  });

  test("encrypted text stays encrypted, and says so", () => {
    const { out, warnings } = prepare(
      '<div>Open</div><en-crypt hint="the usual" cipher="AES" length="128">RU5DMCR2SQ/8</en-crypt>',
    );
    expect(out).toBe(
      "<p>Open</p><p>Encrypted in Evernote (hint: the usual). Decrypt it there to read it.</p><pre><code>RU5DMCR2SQ/8</code></pre>",
    );
    expect(warnings).toHaveLength(1);
  });
});
