// A person filter's value: people by their user id, as the engines compare them.
import { useBackend } from "@lydie/plugin-api";
import { hasValue, toggledValue, usePeopleNames } from "@lydie/plugin-api/databases";
import type { FilterScalar } from "@lydie/plugin-api/databases";
import { Checkbox, dropdownItemStyles, TextField } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { PopoverButton } from "./ui.tsx";

type Props = {
  values: readonly FilterScalar[];
  multiple: boolean;
  onChange: (values: FilterScalar[]) => void;
};

const ME: FilterScalar = { me: true };

const nameOf = (value: FilterScalar, names: ReadonlyMap<string, string>) =>
  typeof value === "object" ? "Me" : (names.get(String(value)) ?? String(value));

export function PersonPicker({ values, multiple, onChange }: Props) {
  const { userId, mode } = useBackend().info;
  const names = usePeopleNames();
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const others = [...names.keys()].filter((id) => id !== userId && id !== "local");
  const known: FilterScalar[] = [ME, ...others];
  const people = [...known, ...values.filter((value) => !hasValue(known, value))];
  const shown = people.filter((p) => nameOf(p, names).toLowerCase().includes(typed.toLowerCase()));
  // A folder has no members: its people are the names written in its files.
  if (mode === "local" && typed && !hasValue(people, typed)) shown.push(typed);
  return (
    <div className="flex w-56 flex-col gap-1">
      <TextField
        size="sm"
        aria-label="Search people"
        placeholder="Search people…"
        value={query}
        onChange={setQuery}
      />
      <ul aria-label="People" className="flex max-h-72 flex-col overflow-auto">
        {shown.map((person) => (
          <li key={JSON.stringify(person)}>
            <Checkbox
              isSelected={hasValue(values, person)}
              onChange={(checked) =>
                onChange(multiple ? toggledValue(values, person) : checked ? [person] : [])
              }
              className={dropdownItemStyles({ className: "gap-2 hover:bg-gray-950/6" })}
            >
              {nameOf(person, names)}
            </Checkbox>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="px-2 py-1 text-xs text-gray-500">No matches</p>}
    </div>
  );
}

// For the advanced builder, where the value is one field in a row.
export function PersonValueButton(props: Props) {
  const names = usePeopleNames();
  const isEmpty = props.values.length === 0;
  const label = isEmpty
    ? "Pick a person"
    : props.values.map((value) => nameOf(value, names)).join(", ");
  return (
    <PopoverButton
      label={`Value: ${label}`}
      button={<span className="max-w-60 truncate">{label}</span>}
      variant="secondary"
      className={isEmpty ? "font-normal text-gray-500" : "font-normal"}
    >
      {() => (
        <div className="p-2">
          <PersonPicker {...props} />
        </div>
      )}
    </PopoverButton>
  );
}
