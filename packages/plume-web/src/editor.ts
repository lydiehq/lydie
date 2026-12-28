import { formatState } from "@lydie/plume";
import type { FormatState, Preset, Request } from "@lydie/plume";
import { history } from "prosemirror-history";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import type { Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import type { DirectEditorProps } from "prosemirror-view";

import { isMac, plumePlugins, runCommand } from "./plugins";
import { plainViews } from "./views";

export type EditorConfig = {
  schema: Schema;
  // A document or its JSON. Without one, the schema's smallest valid document.
  doc?: PMNode | unknown;
  preset: Preset;
  // After the preset's, so the preset's keys win.
  plugins?: Plugin[];
  history?: boolean;
  mac?: boolean;
  onRequest?: (request: Request, view: EditorView) => void;
  // Over plain ones for the node types the schema gives no toDOM.
  nodeViews?: DirectEditorProps["nodeViews"];
  // Anything else prosemirror-view takes, e.g. dispatchTransaction or editable.
  props?: Omit<DirectEditorProps, "state" | "nodeViews">;
};

export type Editor = {
  view: EditorView;
  destroy: () => void;
  command: (name: string, args?: unknown) => boolean;
  format: () => FormatState;
};

export function createEditor(element: HTMLElement, config: EditorConfig): Editor {
  const { schema, preset } = config;
  const doc =
    config.doc === undefined
      ? schema.topNodeType.createAndFill()!
      : isNode(config.doc)
        ? config.doc
        : schema.nodeFromJSON(config.doc);
  const state = EditorState.create({
    doc,
    plugins: [
      ...plumePlugins(preset, { mac: config.mac ?? isMac(), onRequest: config.onRequest }),
      ...(config.history === false ? [] : [history()]),
      ...(config.plugins ?? []),
    ],
  });
  const plain = plainViews(schema, preset);
  const view = new EditorView(element, {
    domParser: plain.domParser,
    ...config.props,
    state,
    nodeViews: { ...plain.nodeViews, ...config.nodeViews },
    markViews: { ...plain.markViews, ...config.props?.markViews },
  });
  return {
    view,
    destroy: () => view.destroy(),
    command: (name, args) => runCommand(view, name, args),
    format: () => formatState(view.state, preset),
  };
}

function isNode(value: unknown): value is PMNode {
  return typeof value === "object" && value !== null && "nodeSize" in value && "type" in value;
}
