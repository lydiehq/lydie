import { expect, test } from "bun:test";

import { decodeEntities, XML_ENTITIES } from "./entities.ts";
import { parseHtmlTable } from "./grid/clipboard.ts";
import { decodeXml } from "./sources/feeds.ts";

test("character references and named entities", () => {
  expect(decodeEntities("&amp;&lt;&GT;&quot;&apos;&nbsp;&#233;&#x1F600;&#X41;")).toBe(
    "&<>\"' é😀A",
  );
  expect(decodeEntities("&nbsp;&copy;", XML_ENTITIES)).toBe("&nbsp;&copy;");
  expect(decodeEntities("&constructor; &toString;")).toBe("&constructor; &toString;");
});

test("a reference that is not a character becomes U+FFFD instead of throwing", () => {
  expect(decodeEntities("&#x110000;|&#99999999;|&#0;|&#xD800;|&#xFFFFFFFF;")).toBe("�|�|�|�|�");
  expect(parseHtmlTable("<table><tr><td>a&#x110000;b</td></tr></table>")).toEqual([["a�b"]]);
  expect(decodeXml("<![CDATA[&#x110000;]]>&#x110000;")).toBe("&#x110000;�");
});
