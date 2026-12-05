import { useApp } from "@lydie/plugin-api";
import { Button, SettingsSection, TextArea } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { parseVimrc } from "./vimrc.ts";

export const VIMRC_KEY = "vimrc";

const EXAMPLE = `inoremap jk <Esc>
let mapleader = " "
nnoremap <leader>w :w<CR>
set clipboard=unnamed`;

export function VimSettingsPage() {
  const app = useApp();
  const [saved, setSaved] = useState(() => app.storage.get<string>(VIMRC_KEY) ?? "");
  const [draft, setDraft] = useState(saved);
  const { skipped } = parseVimrc(draft);
  const apply = () => {
    app.storage.set(VIMRC_KEY, draft.trim() === "" ? null : draft);
    setSaved(draft);
  };
  return (
    <SettingsSection
      title="vimrc"
      description="Mappings (map, nmap, vmap, omap, imap and their noremap forms, unmap), let mapleader, and set clipboard=unnamed and timeoutlen. Kept on this device; it applies as soon as it is saved."
    >
      <div className="flex flex-col gap-2">
        <TextArea
          aria-label="vimrc"
          rows={12}
          value={draft}
          placeholder={EXAMPLE}
          spellCheck={false}
          onChange={(event) => setDraft(event.currentTarget.value)}
          className="font-mono text-xs"
        />
        {skipped.length > 0 && (
          <ul className="flex flex-col gap-0.5 text-xs text-gray-600" aria-label="Skipped lines">
            {skipped.map((line) => (
              <li key={`${line.line}:${line.reason}`}>
                Line {line.line} is skipped: {line.reason}. <code>{line.text}</code>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <Button size="sm" isDisabled={draft === saved} onPress={apply}>
            Apply
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}
