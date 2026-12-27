// The web editor's typing rules (TipTap's StarterKit, Highlight, Link and Lydie's own nodes) as
// rules that run after the text is in the document. Patterns are the web's, so both agree on
// what turns into what.
import type { Schema } from "prosemirror-model";
import { Selection } from "prosemirror-state";
import { findWrapping } from "prosemirror-transform";

import { markRule, textblockTypeRule, wrappingRule } from "../input-rules";
import type { InputRule } from "../input-rules";
import { caretAfterBlock } from "../preset";
import { newFold } from "./toggles";
import type { FoldForm } from "./toggles";

export type WikiLinkAttrs = {
  target: string;
  heading: string | null;
  blockId: string | null;
  alias: string | null;
};

// Reads the text between `[[` and `]]`.
export function parseWikiLink(inner: string): WikiLinkAttrs {
  const pipe = inner.indexOf("|");
  const ref = pipe === -1 ? inner : inner.slice(0, pipe);
  const alias = pipe === -1 ? null : inner.slice(pipe + 1).trim() || null;
  const hash = ref.indexOf("#");
  const target = (hash === -1 ? ref : ref.slice(0, hash)).trim();
  const fragment = hash === -1 ? "" : ref.slice(hash + 1).trim();
  if (fragment.startsWith("^")) {
    return { target, heading: null, blockId: fragment.slice(1) || null, alias };
  }
  return { target, heading: fragment || null, blockId: null, alias };
}

// The text between the brackets. An embed stored before its attributes were split holds all of it
// in `target`, which comes back unchanged.
export function wikiLinkSource(attrs: WikiLinkAttrs): string {
  const part = attrs.heading ? `#${attrs.heading}` : attrs.blockId ? `#^${attrs.blockId}` : "";
  return `${attrs.target}${part}${attrs.alias ? `|${attrs.alias}` : ""}`;
}

export function wikiLinkLabel(attrs: WikiLinkAttrs): string {
  if (attrs.alias) return attrs.alias;
  const parts = [attrs.target, attrs.heading, attrs.blockId && `^${attrs.blockId}`].filter(Boolean);
  return parts.join(" > ");
}

export function lydieInputRules(schema: Schema, form?: FoldForm): InputRule[] {
  const n = schema.nodes;
  const m = schema.marks;
  const rules: InputRule[] = [];
  const add = (name: string, rule: InputRule) => rules.push({ ...rule, name });

  if (n.blockquote) add("quotationMark", wrappingRule(/^\s*["“]\s$/, n.blockquote));
  if (m.strike) add("strikeTilde", markRule(/(?:^|\s)(~(?![\s~])([^~]+)(?<!\s)~)$/, m.strike));

  if (n.heading) {
    add(
      "heading",
      textblockTypeRule(/^(#{1,6})\s$/, n.heading, (match) => ({ level: match[1]!.length })),
    );
  }
  if (n.bulletList) add("bulletList", wrappingRule(/^\s*([-+*])\s$/, n.bulletList));
  if (n.orderedList) {
    add(
      "orderedList",
      wrappingRule(
        /^(\d+)\.\s$/,
        n.orderedList,
        (match) => ({ start: Number(match[1]) }),
        (match, before) => before.childCount + Number(before.attrs.start ?? 1) === Number(match[1]),
      ),
    );
  }
  // Wrapping in the item, not the list, so `[x] ` can tick it; the web never joins the new list
  // to one before it.
  if (n.taskItem) {
    add(
      "taskItem",
      wrappingRule(/^\s*(\[([( |x])?\])\s$/, n.taskItem, (match) => ({
        checked: match[match.length - 1] === "x",
      })),
    );
  }
  if (n.blockquote) add("blockquote", wrappingRule(/^\s*>\s$/, n.blockquote));
  if (n.codeBlock) {
    const language = (match: RegExpExecArray) => ({ language: match[1] ?? null });
    add("codeBlock", textblockTypeRule(/^```([a-z]+)?[\s\n]$/, n.codeBlock, language));
    add("codeBlockTildes", textblockTypeRule(/^~~~([a-z]+)?[\s\n]$/, n.codeBlock, language));
  }
  if (n.horizontalRule) {
    const rule = n.horizontalRule;
    // `—-` is `---` after a keyboard's smart dashes.
    add("horizontalRule", {
      match: /^(?:---|—-|___\s|\*\*\*\s)$/,
      handler: (state, _match, start, end) =>
        state.tr.insert(start - 1, rule.create()).delete(start + 1, end + 1),
    });
  }
  if (n.callout) {
    const callout = n.callout;
    add("callout", {
      match: /^\[!([\w-]+)\]([+-])?\s$/,
      handler(state, match, start, end) {
        const attrs = {
          kind: (match[1] ?? "note").toLowerCase(),
          title: null,
          fold: match[2] ? newFold(form, match[2] === "+") : null,
        };
        const $from = state.doc.resolve(start);
        const tr = state.tr.delete(start, end);
        // Typed as `> [!note] `: the quote becomes the callout.
        for (let depth = $from.depth - 1; depth > 0; depth--) {
          if ($from.node(depth).type.name === "blockquote") {
            return tr.setNodeMarkup($from.before(depth), callout, attrs);
          }
        }
        const range = tr.doc.resolve(start).blockRange();
        const wrapping = range && findWrapping(range, callout, attrs);
        if (!range || !wrapping) return null;
        return tr.wrap(range, wrapping);
      },
    });
  }
  if (n.mathBlock) add("mathBlock", textblockTypeRule(/^\$\$\s$/, n.mathBlock));
  if (n.footnoteDefinition) {
    add(
      "footnoteDefinition",
      wrappingRule(/^\[\^([^\]\s]+)\]:\s$/, n.footnoteDefinition, (match) => ({
        label: match[1] ?? "",
      })),
    );
  }
  if (n.directive) {
    add(
      "directive",
      wrappingRule(/^:::([\w-]+)\s$/, n.directive, (match) => ({
        name: match[1] ?? "",
        attrs: {},
      })),
    );
  }

  if (m.bold) {
    add("bold", markRule(/(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/, m.bold));
    add("boldUnderscores", markRule(/(?:^|\s)(__(?!\s+__)((?:[^_]+))__(?!\s+__))$/, m.bold));
  }
  if (m.italic) {
    add("italic", markRule(/(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))$/, m.italic));
    add("italicUnderscores", markRule(/(?:^|\s)(_(?!\s+_)((?:[^_]+))_(?!\s+_))$/, m.italic));
  }
  if (m.strike) add("strike", markRule(/(?:^|\s)(~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~))$/, m.strike));
  if (m.highlight) {
    add("highlight", markRule(/(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))$/, m.highlight));
  }
  if (m.code) add("code", markRule(/(?:^|[^`])(`([^`]+)`)$/, m.code));

  if (n.wikiLink) {
    const wikiLink = n.wikiLink;
    add("wikiLink", {
      // Not after `!`: that is an embed.
      match: /(?<!!)\[\[([^[\]]+)\]\]$/,
      handler: (state, match, start, end) =>
        state.tr.replaceWith(start, end, wikiLink.create(parseWikiLink(match[1] ?? ""))),
    });
  }
  if (n.embed) {
    const embed = n.embed;
    add("embed", {
      match: /^!\[\[([^[\]]+)\]\]$/,
      handler(state, match, start, end) {
        const $start = state.doc.resolve(start);
        if (start !== $start.start() || end !== $start.end()) return null;
        const before = $start.before();
        const tr = state.tr.replaceWith(
          before,
          $start.after(),
          embed.create(parseWikiLink((match[1] ?? "").trim())),
        );
        // The web keeps an empty paragraph at the end of the document (TipTap's trailing node).
        const paragraph = schema.nodes.paragraph;
        if (paragraph && before + 1 === tr.doc.content.size)
          tr.insert(before + 1, paragraph.create());
        return tr.setSelection(Selection.near(tr.doc.resolve(before + 1)));
      },
    });
  }
  if (n.mathInline) {
    const math = n.mathInline;
    add("mathInline", {
      // Pandoc's rule: no space just inside the dollars, which keeps "$5 and $10" as text.
      match: /(?:^|[^$\\])\$([^\s$](?:[^$]*[^\s$])?)\$$/,
      handler(state, match, start, end) {
        const latex = match[1] ?? "";
        const from = start + match[0].length - latex.length - 2;
        return state.tr.replaceWith(from, end, math.create(null, state.schema.text(latex)));
      },
    });
  }
  if (n.footnoteReference) {
    const reference = n.footnoteReference;
    add("footnoteReference", {
      // Not at the start of a block, where `[^1]: ` begins a definition.
      match: /(?<=.)\[\^([^\]\s]+)\]$/,
      handler: (state, match, start, end) =>
        state.tr.replaceWith(start, end, reference.create({ label: match[1] ?? "" })),
    });
  }
  if (m.link) {
    const link = m.link;
    add("link", {
      // The web finds links with linkifyjs; this takes only what starts with a scheme or `www.`.
      match: /(?:^|\s)((?:https?:\/\/|www\.)[^\s]+?)[.,;:!?)\]'"]*\s$/,
      handler(state, match, start, end) {
        const url = match[1]!;
        const from = start + match[0].indexOf(url);
        const to = from + url.length;
        if (to > end || state.doc.rangeHasMark(from, to, link)) return null;
        if (m.code && state.doc.rangeHasMark(from, to, m.code)) return null;
        if (!state.doc.resolve(from).parent.type.allowsMarkType(link)) return null;
        const href = url.startsWith("www.") ? `https://${url}` : url;
        return state.tr.addMark(from, to, link.create({ href }));
      },
    });
  }
  if (n.image) {
    const image = n.image;
    add("image", {
      // TipTap's Image rule: `![alt](src "title")`.
      match: /(?:^|\s)(!\[(.+|:?)]\((\S+)(?:(?:\s+)["'](\S+)["'])?\))$/,
      handler(state, match, _start, end) {
        const [, whole, alt, src, title] = match;
        const attrs = { src, alt, title: title ?? null };
        const tr = state.tr.replaceWith(end - whole!.length, end, image.create(attrs));
        // TipTap leaves an image that is a block selected, and the next letter replaces it.
        return image.isInline ? tr : caretAfterBlock(tr);
      },
    });
  }
  return rules;
}
