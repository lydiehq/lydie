import type {
  EditPropertyAction,
  EditPropertyEditor,
  EditPropertyOpen,
} from "@lydie/contract/screens";
import { Fragment, useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { DateSheet } from "@/components/property/DateSheet";
import { InlineValue } from "@/components/property/InlineValue";
import { PickHeading, PickList, PickNote, PickRow } from "@/components/property/PickList";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { writeValue } from "@/core/collection-row";
import { useCore } from "@/core/react";

type Props = {
  open: EditPropertyOpen;
  title: string;
  editor: EditPropertyEditor;
  dispatch: (action: EditPropertyAction) => void;
};

export function PropertySheet({ open, title, editor, dispatch }: Props) {
  const core = useCore();
  useEffect(() => {
    if (editor.kind === "choices")
      collectionProbeHooks()?.sheet({
        name: title,
        write: (value) => void writeValue(core, open, value),
        choices: editor.choices.map((choice) => choice.label),
      });
  });
  switch (editor.kind) {
    case "choices":
      return <Choices editor={editor} dispatch={dispatch} />;
    case "date":
      return <DateSheet editor={editor} dispatch={dispatch} />;
    case "text":
      // What is typed is written as the field is left, which closing the sheet does too.
      return (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.typed}
        >
          <InlineValue
            alone
            pageId={open.page}
            name={title}
            type={editor.type}
            text={editor.text}
            shown={editor.text}
            onWrite={(text) => dispatch({ type: "writeText", text })}
          />
        </ScrollView>
      );
    case "none":
      return <PickNote>{editor.note}</PickNote>;
  }
}

type ChoicesProps = {
  editor: Extract<EditPropertyEditor, { kind: "choices" }>;
  dispatch: (action: EditPropertyAction) => void;
};

function Choices({ editor, dispatch }: ChoicesProps) {
  const { placeholder, choices, create, note, other } = editor;
  return (
    <PickList placeholder={placeholder} onType={(text) => dispatch({ type: "search", text })}>
      {choices.map(({ id, label, color, selected, heading }) => (
        <Fragment key={id}>
          {heading ? <PickHeading>{heading}</PickHeading> : null}
          <PickRow
            label={label}
            selected={selected}
            onPress={() => dispatch({ type: "pickChoice", choice: id })}
          >
            {color ? <ValueParts parts={[{ key: id, text: label, color }]} size={16} /> : null}
          </PickRow>
        </Fragment>
      ))}
      {create ? (
        <PickRow label={create} onPress={() => dispatch({ type: "createChoice" })} />
      ) : null}
      {note ? <PickNote>{note}</PickNote> : null}
      {other ? <PickRow label={other} onPress={() => dispatch({ type: "toggleOther" })} /> : null}
    </PickList>
  );
}

const styles = StyleSheet.create({ typed: { flexDirection: "row", padding: 16 } });
