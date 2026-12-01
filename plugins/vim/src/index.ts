import { definePlugin } from "@lydie/plugin-api";

import { createVimExtensions } from "./extension.ts";
import { Indicator } from "./Indicator.tsx";
import { createShared } from "./vim.ts";

const COMMANDS = {
  find: "editor-view.find",
  "find-next": "editor-view.find-next",
  "find-previous": "editor-view.find-previous",
} as const;

export const vimPlugin = definePlugin({
  id: "vim",
  name: "Vim keys",
  description:
    "Edit pages with Vim's keys: normal, insert and visual modes, motions, operators and text objects.",
  optIn: true,
  activate(ctx) {
    // One register and one last change for every page, as in Vim.
    const shared = createShared();
    const extensions = createVimExtensions({
      shared,
      run: (command) => void ctx.app.runCommand(COMMANDS[command]).catch(() => {}),
    });
    return ctx.editor.register({ extensions: () => extensions, overlay: Indicator });
  },
});

export default vimPlugin;
