import { schema } from "@lydie/markdown";
import { BlockSelection } from "@lydie/plume";
import { collaborate } from "@lydie/plume-yjs";
import { keptTextSuite } from "@lydie/plume-yjs/testing/kept-text";
import { TextSelection } from "prosemirror-state";

import { lydiePreset } from "./index";

const config = { ...lydiePreset(schema, { mac: true }), schema, mac: true };

keptTextSuite((page) => {
  const { session, binding } = collaborate(config, page.getXmlFragment("default"), { onFit() {} });
  return {
    state: () => session.state,
    select(anchor, head, blocks) {
      const { tr, doc } = session.state;
      const selection = blocks
        ? BlockSelection.around(doc, anchor, head)!
        : TextSelection.create(doc, anchor, head);
      session.transact(tr.setSelection(selection));
    },
    press: (key) => void session.dispatch({ type: "key", key }),
    type(text) {
      const { anchor, head } = session.snapshot().selection!;
      session.dispatch({ type: "edit", from: anchor, to: head, text, applied: false });
    },
    paste: (text) => void session.dispatch({ type: "paste", text }),
    destroy: () => binding.destroy(),
  };
}, 60);
