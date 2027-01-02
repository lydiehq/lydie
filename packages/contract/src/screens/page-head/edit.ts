import { parseDateValue, rowValue } from "../../collection/index.ts";
import type { DatabaseProperty } from "../../database/index.ts";
import type { PropertyValue } from "../../entities.ts";
import { createViewReader } from "../collection/list.ts";
import { failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type {
  EditPropertyAction,
  EditPropertyEditor,
  EditPropertyEffect,
  EditPropertyState,
} from "./contract.ts";
import { notNumber } from "./lines.ts";
import { createPageValues } from "./page.ts";
import type { PageValuesPorts } from "./page.ts";
import {
  fieldText,
  hasTime,
  optionChoices,
  personChoices,
  pickOption,
  relationChoices,
  relationParams,
  toggled,
  typedValue,
  withDay,
  withEnd,
  withTime,
} from "./values.ts";
import type { DateEnd } from "./values.ts";

export type EditPropertyOpen = { page: string; property: string };
export type EditPropertyScreen = Screen<EditPropertyState, EditPropertyAction, EditPropertyEffect>;

const ENDS = ["start", "end"] as const;

export function editPropertyScreen(
  { page: id, property: propertyId }: EditPropertyOpen,
  ports: PageValuesPorts,
): EditPropertyScreen {
  return createScreen<EditPropertyState, EditPropertyAction, EditPropertyEffect>(
    ({ send, changed }) => {
      const values = createPageValues(id, ports, () => {
        askPages();
        changed();
      });
      const found = createViewReader(ports.views);
      let typed = "";
      // Also the pages a relation's own filter leaves out.
      let everything = false;
      let which: DateEnd = "start";
      let wrongTime = false;

      const now = () => {
        const open = values.now();
        const property = open?.definition.properties.find((p) => p.id === propertyId);
        return open && property ? { ...open, property, value: rowValue(property, open.row) } : null;
      };
      type Open = NonNullable<ReturnType<typeof now>>;

      const target = ({ config }: DatabaseProperty) =>
        config.relation ? values.asker.ask("definition", { id: config.relation.databaseId }) : null;
      function askPages() {
        const property = now()?.property;
        const other = property && target(property)?.data[0];
        if (property && other)
          found.ask(relationParams(property, other, values.asking(), typed, everything));
      }

      const write = (
        { property }: Open,
        value: PropertyValue,
        closes: boolean,
        created?: string,
      ) => {
        values.write(property, value, created).then(
          () => {
            if (closes) send({ type: "close" });
          },
          failed(send, `Could not change ${property.name}`),
        );
      };

      const choices = (
        placeholder: string,
        more: Partial<Extract<EditPropertyEditor, { kind: "choices" }>>,
      ): EditPropertyEditor => ({
        kind: "choices",
        placeholder,
        choices: [],
        create: null,
        note: null,
        other: null,
        ...more,
      });
      const plain = (choice: { id: string; label: string; selected: boolean }) => ({
        ...choice,
        color: null,
        heading: null,
      });

      const editorOf = ({ property, row, value }: Open): EditPropertyEditor => {
        switch (property.type) {
          case "select":
          case "status":
          case "multiSelect": {
            const { choices: options, create } = optionChoices(property, value, typed);
            return choices("Search or create", {
              choices: options.map(({ name, color, selected, heading = null }) => ({
                id: name,
                label: name,
                color,
                selected,
                heading,
              })),
              create: create && `Create “${create}”`,
              note: options.length === 0 && !create ? "Type to create an option" : null,
            });
          }
          case "person": {
            const people = personChoices(values.names(), value, typed);
            return choices("Search people", {
              choices: people.map(plain),
              note: people.length === 0 ? "Nobody by that name" : null,
            });
          }
          case "relation": {
            const other = target(property);
            if (!other || (other.data.length === 0 && !other.isLoading))
              return { kind: "none", note: "The collection it links to is not on this device." };
            const { rows, isLoading } = found.getSnapshot();
            const pages = relationChoices(property, row, rows, typed);
            return choices("Search pages", {
              choices: pages.map(plain),
              note: pages.length === 0 && !isLoading ? "No pages found" : null,
              other: property.config.relation?.filter
                ? everything
                  ? "Show only the pages offered"
                  : "Show all pages"
                : null,
            });
          }
          case "date": {
            const parts = parseDateValue(value);
            const ranged = Boolean(parts?.end);
            const from = parts?.start.slice(0, 10) ?? null;
            return {
              kind: "date",
              from,
              to: parts?.end?.slice(0, 10) ?? from,
              today: values.asking().today,
              end: ranged ? which : null,
              times: !hasTime(property, value)
                ? []
                : ENDS.filter((end) => end === "start" || ranged).map((end) => ({
                    end,
                    label: end === "end" ? "Ends at" : ranged ? "Starts at" : "Time",
                    text: parts?.[end]?.slice(11, 16) ?? "",
                    enabled: Boolean(parts?.[end]),
                  })),
              note: wrongTime ? "Type a time such as 14:30, with the end after the start." : null,
              ranged: property.config.range || ranged ? ranged : null,
              canClear: parts !== null,
            };
          }
          case "text":
          case "number":
          case "url":
          case "email":
          case "phone":
            return { kind: "text", text: fieldText(value), type: property.type };
          default:
            return { kind: "none", note: `${property.name} is not edited here.` };
        }
      };

      const pick = (open: Open, choice: string) => {
        const { property, value } = open;
        if (property.type === "person") write(open, toggled(value, choice), false);
        else if (property.type === "relation") {
          const isOne = property.config.relation?.limit === "one";
          write(open, toggled(value, choice, isOne), isOne);
        } else write(open, pickOption(property, value, choice), property.type !== "multiSelect");
      };

      const act = (action: EditPropertyAction, open: Open) => {
        const { property, value } = open;
        const editor = editorOf(open);
        const date = editor.kind === "date" ? editor : null;
        const list = editor.kind === "choices" ? editor : null;
        const { today } = values.asking();
        const time = hasTime(property, value);
        const ranged = Boolean(parseDateValue(value)?.end);
        switch (action.type) {
          case "search":
            if (!list) return;
            typed = action.text;
            askPages();
            changed();
            return;
          case "toggleOther":
            if (!list?.other) return;
            everything = !everything;
            askPages();
            changed();
            return;
          case "pickChoice":
            if (list?.choices.some(({ id: each }) => each === action.choice))
              pick(open, action.choice);
            return;
          case "createChoice":
            if (!list?.create) return;
            write(
              open,
              pickOption(property, value, typed.trim()),
              property.type !== "multiSelect",
              typed.trim(),
            );
            return;
          case "pickDay": {
            if (!date) return;
            const end = ranged ? which : "start";
            if (ranged) which = end === "start" ? "end" : "start";
            write(open, withDay(value, end, action.day, time), !ranged && !time);
            return;
          }
          case "pickToday":
            if (!date) return;
            write(open, withDay(ranged ? null : value, "start", today, time), !time);
            return;
          case "pickEnd":
            if (!date?.end) return;
            which = action.end;
            changed();
            return;
          case "setRanged":
            if (!date || date.ranged === null || date.ranged === action.on) return;
            which = action.on ? "end" : "start";
            write(open, withEnd(value, action.on, today), false);
            return;
          case "typeTime": {
            if (!date?.times.some(({ end, enabled }) => end === action.end && enabled)) return;
            const next = withTime(value, action.end, action.text);
            wrongTime = next === null;
            if (next) write(open, next, false);
            else changed();
            return;
          }
          case "clear":
            if (!date?.canClear) return;
            write(open, null, true);
            return;
          case "writeText": {
            if (editor.kind !== "text" || action.text === fieldText(value)) return;
            const next = typedValue(property.type, action.text);
            if (next === undefined) send(notNumber(action.text, property.name));
            else if (next !== (value ?? null)) write(open, next, false);
          }
        }
      };

      return {
        state() {
          const open = now();
          if (open)
            return {
              phase: "ready",
              message: null,
              title: open.property.name,
              editor: editorOf(open),
            };
          // The property itself may be what is gone.
          return { ...values.without(), title: "", editor: null };
        },
        dispatch(action) {
          const open = now();
          if (open) act(action, open);
        },
        connect() {
          const offs = [values.connect(), found.subscribe(changed)];
          askPages();
          return () => {
            for (const off of offs) off();
          };
        },
      };
    },
  );
}
