import type {
  DatabaseDefinition,
  DatabaseProperty,
  Document,
  PropertyValue,
  ViewRow,
} from "@lydie/contract";
import { rowValue } from "@lydie/contract/collection";
import { Fragment, useEffect, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ValueParts } from "@/components/collection/ValueParts";
import { DateSheet } from "@/components/property/DateSheet";
import { InlineValue } from "@/components/property/InlineValue";
import { PickHeading, PickList, PickNote, PickRow } from "@/components/property/PickList";
import { useAsking, useDefinition, useNames, useRow, useViewWindow } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import {
  fieldText,
  optionChoices,
  personChoices,
  pickOption,
  relationChoices,
  relationParams,
  setValue,
  toggled,
} from "@/core/collection-row";
import { useCore } from "@/core/react";

type Props = {
  definition: DatabaseDefinition;
  property: DatabaseProperty;
  page: Document;
  onDone: () => void;
};

export function PropertySheet({ definition, property, page, onDone }: Props) {
  const core = useCore();
  const { today } = useAsking();
  const stored = useRow(definition, page);
  // What was picked here, over what is stored: a second tap adds to the first, whether or not that
  // has been written.
  const [ahead, setAhead] = useState<{ value: PropertyValue } | null>(null);
  const row = ahead
    ? { ...stored, properties: { ...stored.properties, [property.key]: ahead.value } }
    : stored;
  const onWrite = (value: PropertyValue) => {
    setAhead({ value });
    setValue(core, property, page.id, value).catch((error: unknown) => {
      setAhead(null);
      alertFailure(`Could not change ${property.name}`)(error);
    });
  };
  const edit = { property, row, onWrite, onDone };
  switch (property.type) {
    case "select":
    case "status":
    case "multiSelect":
      return <Options {...edit} />;
    case "person":
      return <People {...edit} />;
    case "relation":
      return <Relation {...edit} />;
    case "date":
      return <DateSheet {...edit} value={rowValue(property, row)} today={today} />;
    case "text":
    case "number":
    case "url":
    case "email":
    case "phone":
      return <Typed property={property} row={stored} />;
    default:
      return <PickNote>{property.name} is not edited here.</PickNote>;
  }
}

// What is typed is written as the field is left, which closing the sheet does too.
function Typed({ property, row }: { property: DatabaseProperty; row: ViewRow }) {
  const core = useCore();
  const value = rowValue(property, row);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.typed}
    >
      <InlineValue
        alone
        pageId={row.id}
        property={property}
        value={value}
        shown={fieldText(value)}
        onWrite={(next) =>
          setValue(core, property, row.id, next).then(
            () => true,
            (error: unknown) => {
              alertFailure(`Could not change ${property.name}`)(error);
              return false;
            },
          )
        }
      />
    </ScrollView>
  );
}

type EditProps = {
  property: DatabaseProperty;
  row: ViewRow;
  onWrite: (value: PropertyValue) => void;
  onDone: () => void;
};

function useSheetProbe(name: string, write: (value: PropertyValue) => void, choices: string[]) {
  useEffect(() => {
    collectionProbeHooks()?.sheet({ name, write, choices });
  });
}

function Options({ property, row, onWrite, onDone }: EditProps) {
  const [typed, setTyped] = useState("");
  const value = rowValue(property, row);
  const { choices, create } = optionChoices(property, value, typed);
  const pick = (name: string) => {
    onWrite(pickOption(property, value, name));
    if (property.type !== "multiSelect") onDone();
  };
  useSheetProbe(
    property.name,
    onWrite,
    choices.map((choice) => choice.name),
  );
  return (
    <PickList placeholder="Search or create" onType={setTyped}>
      {choices.map(({ name, color, selected, heading }) => (
        <Fragment key={name}>
          {heading ? <PickHeading>{heading}</PickHeading> : null}
          <PickRow label={name} selected={selected} onPress={() => pick(name)}>
            <ValueParts parts={[{ key: name, text: name, color }]} size={16} />
          </PickRow>
        </Fragment>
      ))}
      {create ? <PickRow label={`Create “${create}”`} onPress={() => pick(create)} /> : null}
      {choices.length === 0 && !create ? <PickNote>Type to create an option</PickNote> : null}
    </PickList>
  );
}

function People({ property, row, onWrite }: EditProps) {
  const [typed, setTyped] = useState("");
  const value = rowValue(property, row);
  const people = personChoices(useNames(), value, typed);
  useSheetProbe(
    property.name,
    onWrite,
    people.map((person) => person.label),
  );
  return (
    <PickList placeholder="Search people" onType={setTyped}>
      {people.map(({ id, label, selected }) => (
        <PickRow
          key={id}
          label={label}
          selected={selected}
          onPress={() => onWrite(toggled(value, id))}
        />
      ))}
      {people.length === 0 ? <PickNote>Nobody by that name</PickNote> : null}
    </PickList>
  );
}

function Relation({ property, row, onWrite, onDone }: EditProps) {
  const [typed, setTyped] = useState("");
  const [everything, setEverything] = useState(false);
  const relation = property.config.relation;
  const target = useDefinition(relation?.databaseId ?? null);
  const asking = useAsking();
  const other = target.data[0];
  const { rows, isLoading } = useViewWindow(
    other ? relationParams(property, other, asking, typed, everything) : null,
  );
  const pages = relationChoices(property, row, rows, typed);
  const one = relation?.limit === "one";
  useSheetProbe(
    property.name,
    onWrite,
    pages.map((page) => page.label),
  );
  if (!other && !target.isLoading)
    return <PickNote>The collection it links to is not on this device.</PickNote>;
  return (
    <PickList placeholder="Search pages" onType={setTyped}>
      {pages.map(({ id, label, selected }) => (
        <PickRow
          key={id}
          label={label}
          selected={selected}
          onPress={() => {
            onWrite(toggled(rowValue(property, row), id, one));
            if (one) onDone();
          }}
        />
      ))}
      {pages.length === 0 && !isLoading ? <PickNote>No pages found</PickNote> : null}
      {relation?.filter ? (
        <PickRow
          label={everything ? "Show only the pages offered" : "Show all pages"}
          onPress={() => setEverything(!everything)}
        />
      ) : null}
    </PickList>
  );
}

const styles = StyleSheet.create({ typed: { flexDirection: "row", padding: 16 } });
