import { definePlugin } from "@lydie/plugin-api";

import { createVimExtensions } from "./extension.ts";
import { Indicator } from "./Indicator.tsx";
import { VIMRC_KEY, VimSettingsPage } from "./Settings.tsx";
import { createShared } from "./vim.ts";
import { parseVimrc } from "./vimrc.ts";

const COMMANDS = {
  find: "editor-view.find",
  "find-next": "editor-view.find-next",
  "find-previous": "editor-view.find-previous",
  close: "core.closeTab",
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
    let parsed = { source: "", config: parseVimrc("").config };
    const extensions = createVimExtensions({
      shared,
      run: (command) => void ctx.app.runCommand(COMMANDS[command]).catch(() => {}),
      config: () => {
        const source = ctx.app.storage.get<string>(VIMRC_KEY) ?? "";
        if (source !== parsed.source) parsed = { source, config: parseVimrc(source).config };
        return parsed.config;
      },
    });
    ctx.editor.register({ extensions: () => extensions, overlay: Indicator });
    ctx.settings.register({
      id: "vim",
      group: "App",
      title: "Vim",
      order: 30,
      description: "Mappings and options for the Vim plugin, as a vimrc.",
      keywords: ["vim", "vimrc", "jk", "escape", "mapping", "leader", "clipboard"],
      component: VimSettingsPage,
    });
  },
});

export default vimPlugin;
