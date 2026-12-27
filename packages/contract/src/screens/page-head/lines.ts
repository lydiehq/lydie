// The properties of a page, one under the other, and what is done with one where it stands.
import { buttonLabel, isEditableType, rowValue } from "../../collection/index.ts";
import type { DatabaseProperty } from "../../database/index.ts";
import { lineOfOne } from "../collection/body.ts";
import { pressButton } from "../collection/writes.ts";
import type { Writer } from "../screen.ts";
import type { PageHeadAction, PagePropertiesEffect, PropertyLine } from "./contract.ts";
import type { PageValues } from "./page.ts";
import { addressOf, fieldText, typedValue } from "./values.ts";

type LineAction = Extract<
  PageHeadAction,
  { type: "pressProperty" | "writeProperty" | "openAddress" }
>;

const TYPED = new Set<DatabaseProperty["type"]>(["text", "number", "url", "email", "phone"]);

function editOf({ type }: DatabaseProperty, canEdit: boolean): PropertyLine["edit"] {
  if (type === "checkbox") return "toggle";
  if (type === "button") return "run";
  if (!canEdit || !isEditableType(type) || type === "files") return "none";
  return TYPED.has(type) ? "type" : "open";
}

export const notNumber = (text: string, name: string) => ({
  type: "toast" as const,
  style: "error" as const,
  message: "Not a number",
  detail: `“${text}” cannot be the ${name}.`,
});

export function createLines(
  id: string,
  values: PageValues,
  {
    writer,
    send,
    changed,
  }: {
    writer: Pick<Writer, "execute">;
    send: (effect: PagePropertiesEffect) => void;
    changed: () => void;
  },
) {
  const busy = new Set<string>();
  const fails = (message: string) => (error: unknown) =>
    send({
      type: "toast",
      style: "error",
      message,
      detail: error instanceof Error ? error.message : String(error),
    });

  return {
    lines(properties: readonly DatabaseProperty[]): PropertyLine[] {
      const open = values.now();
      if (!open) return [];
      const canEdit = values.canEdit();
      return properties.map((property): PropertyLine => {
        const value = rowValue(property, open.row);
        const { type } = property;
        const edit = editOf(property, canEdit);
        return {
          id: property.id,
          name: property.name,
          type,
          values: lineOfOne(property, open.row, values.names()),
          edit,
          text: edit === "type" ? fieldText(value) : "",
          checked: type === "checkbox" && value === true,
          button: type === "button" ? buttonLabel(property) : null,
          enabled:
            canEdit && (type !== "button" || Boolean(property.config.button?.actions.length)),
          busy: busy.has(property.id),
          link: addressOf(type, value) !== null,
        };
      });
    },
    act(action: LineAction) {
      const open = values.now();
      const property = open?.definition.properties.find((p) => p.id === action.property);
      if (!open || !property) return;
      const { name } = property;
      const value = rowValue(property, open.row);
      if (action.type === "openAddress") {
        const address = addressOf(property.type, value);
        if (address) send({ type: "openAddress", address, failed: `Could not open ${name}` });
        return;
      }
      const edit = editOf(property, values.canEdit());
      if (!values.canEdit()) return;
      if (action.type === "writeProperty") {
        if (edit !== "type" || action.text === fieldText(value)) return;
        const next = typedValue(property.type, action.text);
        if (next === undefined) send(notNumber(action.text, name));
        // As it was ("5.0" for 5).
        else if (next !== (value ?? null))
          values.write(property, next).catch(fails(`Could not change ${name}`));
        return;
      }
      switch (edit) {
        case "toggle":
          values.write(property, value !== true).catch(fails(`Could not change ${name}`));
          return;
        case "open":
          send({ type: "editProperty", page: id, property: property.id });
          return;
        case "run":
          if (busy.has(property.id) || !property.config.button?.actions.length) return;
          busy.add(property.id);
          changed();
          pressButton(writer, property.id, id)
            .catch(fails(`“${buttonLabel(property)}” did not run`))
            .finally(() => {
              busy.delete(property.id);
              changed();
            });
      }
    },
  };
}
