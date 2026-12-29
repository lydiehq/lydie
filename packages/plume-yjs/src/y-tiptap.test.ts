// y-tiptap's own tests, on the phone's engine and on the copy of its source.
import { afterAll, beforeAll } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { standardPreset } from "@lydie/plume";
import type { Schema } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import type * as Y from "yjs";

import { onThePhone } from "../test/y-tiptap/not-applicable";
import { schema as standard } from "../test/y-tiptap/test-schema";
import { upstreamSuite } from "../test/y-tiptap/upstream";
import { collaborate } from "./index";

// For the web editors some of them put beside it.
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

upstreamSuite((document: Y.Doc, schema: Schema = standard, _withUndo, awareness) => {
  const { session, binding } = collaborate(
    { ...standardPreset(schema, {}), schema },
    document.getXmlFragment("prosemirror"),
    { onFit() {}, ...(awareness && { awareness }) },
  );
  return {
    binding,
    get state() {
      return session.state;
    },
    dispatch: (tr: Transaction) => void session.transact(tr),
    destroy: () => binding.destroy(),
  };
}, onThePhone);
