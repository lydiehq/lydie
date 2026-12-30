import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";

export { parseMdast } from "../src/syntax";

// With none of our constructs.
export const parseAsMicromark = (text: string) =>
  fromMarkdown(text, { extensions: [gfm({ singleTilde: false })] });
