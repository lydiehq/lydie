import { schema } from "@lydie/markdown";

import { standardPreset } from "../src/index";
import type { Preset } from "../src/index";

const FILLS = { note: "info", tip: "success", warning: "warning", danger: "danger" } as const;

// Lydie's own nodes on top of the standard ones. This belongs with the schema once an
// adapter uses it.
export function lydiePreset(): Preset {
  const preset = standardPreset(schema);
  return {
    ...preset,
    definitions: {
      ...preset.definitions,
      blocks: {
        ...preset.definitions.blocks,
        callout: {
          tier: "container",
          style: (node) => ({
            fill: FILLS[node.attrs.kind as keyof typeof FILLS] ?? "neutral",
            ...(node.attrs.title ? { title: String(node.attrs.title) } : {}),
          }),
        },
        column: {
          tier: "container",
          style: (node, { index }) => ({
            column: {
              index,
              width: typeof node.attrs.width === "number" ? node.attrs.width : null,
            },
          }),
        },
        wikiLink: {
          tier: "atom",
          view: (node) => ({
            kind: "pill",
            text: String(node.attrs.alias ?? node.attrs.target),
            tone: "link",
          }),
          label: (node) => `Link to ${String(node.attrs.alias ?? node.attrs.target)}`,
        },
        embed: {
          tier: "atom",
          view: (node) => ({
            kind: "component",
            name: "embed",
            props: node.attrs,
            fallback: { kind: "pill", text: String(node.attrs.target), tone: "link" },
          }),
          label: (node) => `Embedded ${String(node.attrs.target)}`,
        },
        footnoteReference: {
          tier: "atom",
          view: (node) => ({ kind: "pill", text: String(node.attrs.label), tone: "neutral" }),
          label: (node) => `Footnote ${String(node.attrs.label)}`,
        },
        mathInline: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: node.textContent, style: "mono" }),
          label: (node) => node.textContent,
        },
        rawBlock: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: String(node.attrs.source), style: "mono" }),
          label: () => "Source",
        },
        rawInline: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: String(node.attrs.source), style: "mono" }),
          label: () => "Source",
        },
      },
    },
  };
}
