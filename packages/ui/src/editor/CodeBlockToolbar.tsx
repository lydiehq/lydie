import { useEffect, useState } from "react";
import {
  Autocomplete,
  Button as AriaButton,
  Label,
  ListBox,
  Popover,
  SearchField,
  Select,
  SelectValue,
  useFilter,
} from "react-aria-components";

import { Button } from "../components/Button";
import { Input } from "../components/Field";
import { DropdownItem } from "../components/ListBox";
import { focusRingClass } from "../components/utils";
import { CheckRegular, Copy2Regular, DownRegular } from "../icons/mingcute";

type Props = {
  language: string | null;
  languages: string[];
  onLanguageChange: (language: string | null) => void;
  // False on a read-only page: the language is a label, copying still works.
  isEditable: boolean;
  copy: () => Promise<void>;
};

// A code block's corner: the language and a copy button. Fills @lydie/editor's
// `renderCodeBlockToolbar`; share pages draw it over their code blocks too.
export function CodeBlockToolbar({
  language,
  languages,
  onLanguageChange,
  isEditable,
  copy,
}: Props) {
  return (
    <div className="flex items-center gap-0.5 rounded-md bg-gray-50">
      {isEditable ? (
        <CodeLanguagePicker language={language} languages={languages} onChange={onLanguageChange} />
      ) : (
        language && <span className="px-1.5 text-sm font-medium text-gray-500">{language}</span>
      )}
      <CopyCodeButton copy={copy} />
    </div>
  );
}

type Status = { kind: "idle" } | { kind: "done"; text: "Copied" | "Could not copy"; at: number };

function CopyCodeButton({ copy }: { copy: () => Promise<void> }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  useEffect(() => {
    if (status.kind === "idle") return;
    const timer = setTimeout(() => setStatus({ kind: "idle" }), 1500);
    return () => clearTimeout(timer);
  }, [status]);
  const done = (text: "Copied" | "Could not copy") => () =>
    setStatus({ kind: "done", text, at: Date.now() });
  return (
    <>
      <output className="text-xs text-gray-500 not-empty:pl-1">
        {status.kind === "done" ? status.text : ""}
      </output>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy code"
        onPress={() => void copy().then(done("Copied"), done("Could not copy"))}
      >
        {status.kind === "done" && status.text === "Copied" ? <CheckRegular /> : <Copy2Regular />}
      </Button>
    </>
  );
}

const AUTO = "__auto";

// v1's code block LanguageSelect: a searchable select.
function CodeLanguagePicker({
  language,
  languages,
  onChange,
}: {
  language: string | null;
  languages: string[];
  onChange: (language: string | null) => void;
}) {
  const { contains } = useFilter({ sensitivity: "base" });
  const items = [{ id: AUTO, name: "auto" }, ...languages.map((name) => ({ id: name, name }))];

  return (
    <Select
      value={language ?? AUTO}
      onChange={(key) => onChange(key === null || key === AUTO ? null : String(key))}
    >
      <Label className="sr-only">Code language</Label>
      <AriaButton
        className={`flex h-6 items-center gap-x-1 rounded-md pr-1 pl-1.5 hover:bg-gray-950/5 ${focusRingClass}`}
      >
        <SelectValue className="text-sm font-medium text-gray-700" />
        <DownRegular className="size-4 text-gray-500" />
      </AriaButton>
      <Popover className="flex max-h-72 w-48 flex-col rounded-lg bg-elevated shadow-popover">
        <Autocomplete filter={contains}>
          <SearchField aria-label="Search languages" className="m-1" autoFocus>
            <Input placeholder="Search" size="sm" className="w-full" />
          </SearchField>
          <ListBox items={items} className="min-h-0 flex-1 overflow-auto p-1 outline-none">
            {(item) => <DropdownItem id={item.id}>{item.name}</DropdownItem>}
          </ListBox>
        </Autocomplete>
      </Popover>
    </Select>
  );
}
