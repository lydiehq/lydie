// What the phone and the web will do: one document on two Y.Docs that exchange their updates
// and their awareness, as two devices do through the server. The left pane is the phone's kind
// of adapter (the Plume demo's DomView: no prosemirror-view) over a session bound by plume-yjs;
// the right pane is prosemirror-view with this package's preset and y-tiptap's plugins, as the
// web editor has them.
import { standardPreset } from "@lydie/plume";
import { SAMPLE } from "@lydie/plume/demo/sample";
import { DomView } from "@lydie/plume/demo/view";
import { htmlClipboard } from "@lydie/plume/html";
import { parse } from "@lydie/plume/testing/markdown";
import { testSchema as schema } from "@lydie/plume/testing/schema";
import {
  prosemirrorToYXmlFragment,
  yCursorPlugin,
  ySyncPlugin,
  yUndoPlugin,
} from "@tiptap/y-tiptap";
import type { Plugin } from "prosemirror-state";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import { collaborate } from "../../plume-yjs/src/index";
import { createEditor } from "../src/index";
import type { Editor } from "../src/index";

const FROM_THE_OTHER = Symbol("the other device");

export function openPair(native: HTMLElement, web: HTMLElement, plugins: Plugin[]): Editor {
  document.body.classList.add("pair");
  for (const hidden of document.querySelectorAll<HTMLElement>(".native-page, .web-title"))
    hidden.hidden = false;
  document.querySelector<HTMLElement>("aside")!.hidden = true;

  const phoneDoc = new Y.Doc();
  const webDoc = new Y.Doc();
  prosemirrorToYXmlFragment(parse(SAMPLE).doc, webDoc.getXmlFragment("default"));
  Y.applyUpdate(phoneDoc, Y.encodeStateAsUpdate(webDoc), FROM_THE_OTHER);
  for (const [from, to] of [
    [phoneDoc, webDoc],
    [webDoc, phoneDoc],
  ] as const) {
    from.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== FROM_THE_OTHER) Y.applyUpdate(to, update, FROM_THE_OTHER);
    });
  }
  const phoneAwareness = new Awareness(phoneDoc);
  const webAwareness = new Awareness(webDoc);
  for (const [from, to] of [
    [phoneAwareness, webAwareness],
    [webAwareness, phoneAwareness],
  ] as const) {
    from.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (origin === FROM_THE_OTHER) return;
        const changed = [...added, ...updated, ...removed];
        applyAwarenessUpdate(to, encodeAwarenessUpdate(from, changed), FROM_THE_OTHER);
      },
    );
  }

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const preset = standardPreset(schema, { mac, tables: "grid" });
  const { session } = collaborate(
    { ...preset, ...htmlClipboard(schema), schema, mac },
    phoneDoc.getXmlFragment("default"),
    { awareness: phoneAwareness, user: { name: "Phone", color: "#d4553b" }, carets: true },
  );
  const phone = new DomView(native, session, () => {});

  webAwareness.setLocalStateField("user", { name: "Web", color: "#3b6fd4" });
  const editor = createEditor(web, {
    schema,
    preset,
    history: false,
    plugins: [
      ySyncPlugin(webDoc.getXmlFragment("default")),
      yCursorPlugin(webAwareness),
      yUndoPlugin(),
      ...plugins,
    ],
  });
  Object.assign(window, { pair: { phone, session, web: editor, phoneDoc, webDoc } });
  return editor;
}
