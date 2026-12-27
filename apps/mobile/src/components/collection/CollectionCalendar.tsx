import type { DatabaseDefinition, DatabaseProperty, DatabaseView, ViewRow } from "@lydie/contract";
import { isSheet, isStoredType } from "@lydie/contract";
import { gridDays, monthLabel, shiftAnchor } from "@lydie/contract/collection";
import * as Haptics from "expo-haptics";
import type { ComponentProps, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { BackEdge } from "@/components/collection/BackEdge";
import { CalendarDays, weekHeight } from "@/components/collection/CalendarDays";
import { CollectionRow } from "@/components/collection/CollectionRow";
import { usePrefetchRows } from "@/components/collection/use-prefetch-rows";
import { Waiting } from "@/components/collection/Waiting";
import { Icon } from "@/components/Icon";
import { sayWithoutText } from "@/components/say-without-text";
import { useOpenPage } from "@/components/use-open-page";
import { createRow, placingDate } from "@/core/collection";
import {
  calendarMode,
  calendarParams,
  dayName,
  dayProperties,
  pagesBetween,
  rowsByDay,
  saysMore,
  selectedDay,
  shownDays,
} from "@/core/collection-calendar";
import { useAsking, useNames, useViewWindow } from "@/core/collection-hooks";
import { listHeights } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { leadingCheck } from "@/core/collection-row";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

// Months (or weeks) either side of today's.
const REACH = 600;
const PAGES = Array.from({ length: 2 * REACH + 1 }, (_, i) => i - REACH);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SIDE = 12;
// The pages of a day that are fetched before they are opened: about what is left of the screen.
const NEXT = 8;
const NOTHING = new Map<string, ViewRow[]>();

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  head: ReactNode;
  edited: boolean;
  search: string;
  readOnly: boolean;
  onScrolled: (offset: number) => void;
};

export function CollectionCalendar(props: Props) {
  const { colors } = useTheme();
  const property = placingDate(props.definition, props.view);
  if (property) return <Calendar {...props} property={property} />;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      {props.head}
      <Text style={[styles.empty, { color: colors.secondary }]}>
        A calendar needs a date property to place pages by
      </Text>
    </ScrollView>
  );
}

function Calendar({
  definition,
  view,
  property,
  edited,
  head,
  search,
  readOnly,
  onScrolled,
}: Props & { property: DatabaseProperty }) {
  const core = useCore();
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const { prepare, open } = useOpenPage();
  const names = useNames();
  const asking = useAsking();
  const { today } = asking;
  const [base] = useState(today);
  // Which month or week is on screen, counted from the one of `base`; the scroll decides it.
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const pager = useRef<FlatList<number>>(null);

  const mode = calendarMode(view);
  const anchor = shiftAnchor(base, mode, page);
  const { rows, answers, error } = useViewWindow(
    calendarParams(definition, view, property, asking, anchor, search),
  );
  const isLoading = answers?.window?.range?.start !== gridDays(anchor, mode)[0];
  const byDay = rowsByDay(property, rows, shownDays(view, anchor));
  const day = selectedDay(view, anchor, picked, today);
  const listed = byDay.get(day) ?? [];

  const { plain, dated } = dayProperties(definition, view, property);
  const { check, rest } = leadingCheck(plain);
  const { rest: datedRest } = leadingCheck(dated);
  const valued = rest.length > 0 || listed.some((row) => saysMore(property, row));
  const height = listHeights(fontScale, valued).row;
  const perWeek = view.config.layout.showWeekends === false ? 5 : 7;
  const gridHeight = weekHeight(fontScale) * (mode === "week" ? 1 : 6);

  const goTo = (next: number) => {
    if (Math.abs(next) > REACH) return;
    pager.current?.scrollToIndex({ index: next + REACH, animated: Math.abs(next - page) === 1 });
  };
  const pick = (chosen: string) => {
    setPicked(chosen);
    const on = pagesBetween(mode, base, chosen);
    if (on !== page) goTo(on);
  };

  // A second tap while the first page is being made would make two.
  const creating = useRef(false);
  const canAdd = !readOnly && isStoredType(property.type);
  const add = () => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createRow(core, definition, {
      view,
      edited,
      me: asking.me,
      values: { [property.id]: day },
    });
    created
      .then((made) => {
        open(id, { isNew: true });
        sayWithoutText(made);
      }, alertFailure("Could not make a page"))
      .finally(() => {
        creating.current = false;
      });
  };

  useEffect(() => {
    collectionProbeHooks()?.calendar({
      viewId: view.id,
      isLoading,
      days: Object.fromEntries([...byDay].map(([on, found]) => [on, found.map((r) => r.title)])),
      selected: day,
      pick,
      step: (by) => goTo(page + by),
      add,
    });
  });

  const onRows = usePrefetchRows(definition);
  useEffect(() => onRows(listed.slice(0, NEXT).map((row) => row.id)));

  const rowOf = (row: ViewRow | undefined) => (
    <CollectionRow
      row={row}
      check={check}
      properties={row && saysMore(property, row) ? datedRest : rest}
      names={names}
      height={height}
      readOnly={readOnly}
      onPrepare={prepare}
      onOpen={open}
      menu={isSheet(definition.database.config) ? "record" : "row"}
    />
  );

  return (
    <FlatList
      data={listed}
      keyExtractor={(row) => row.id}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) =>
        onScrolled(contentOffset.y + contentInset.top)
      }
      ListHeaderComponent={
        <View>
          {head}
          <View style={styles.bar}>
            <Text
              accessibilityRole="header"
              maxFontSizeMultiplier={1.4}
              style={[styles.month, { color: colors.text }]}
            >
              {monthLabel(day)}
            </Text>
            <Step
              icon={{ ios: "chevron.left", android: "chevron_left" }}
              label={mode === "week" ? "Previous week" : "Previous month"}
              onPress={() => goTo(page - 1)}
            />
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => pick(today)}
              style={styles.today}
            >
              <Text maxFontSizeMultiplier={1.4} style={[styles.todayText, { color: colors.text }]}>
                Today
              </Text>
            </Pressable>
            <Step
              icon={{ ios: "chevron.right", android: "chevron_right" }}
              label={mode === "week" ? "Next week" : "Next month"}
              onPress={() => goTo(page + 1)}
            />
          </View>
          <View style={styles.weekdays} importantForAccessibility="no-hide-descendants">
            {WEEKDAYS.slice(0, perWeek).map((name) => (
              <Text
                key={name}
                accessible={false}
                numberOfLines={1}
                maxFontSizeMultiplier={1.4}
                style={[styles.weekday, { color: colors.secondary }]}
              >
                {name}
              </Text>
            ))}
          </View>
          <View>
            <FlatList
              // A page is as wide as the screen: turned, it starts again at the same month.
              key={width}
              ref={pager}
              horizontal
              pagingEnabled
              data={PAGES}
              keyExtractor={String}
              initialScrollIndex={page + REACH}
              getItemLayout={(_, index) => ({ index, length: width, offset: width * index })}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              windowSize={3}
              showsHorizontalScrollIndicator={false}
              scrollEventThrottle={32}
              onScroll={({ nativeEvent }) =>
                setPage(Math.round(nativeEvent.contentOffset.x / width) - REACH)
              }
              style={{ height: gridHeight }}
              renderItem={({ item }) => {
                const of = shiftAnchor(base, mode, item);
                return (
                  <View style={{ width, paddingHorizontal: SIDE }}>
                    <CalendarDays
                      days={shownDays(view, of)}
                      perWeek={perWeek}
                      month={mode === "month" ? of.slice(0, 7) : null}
                      today={today}
                      selected={item === page ? day : null}
                      byDay={item === page ? byDay : NOTHING}
                      onPick={pick}
                    />
                  </View>
                );
              }}
            />
            <BackEdge />
          </View>
          <View style={[styles.day, { borderTopColor: colors.border }]}>
            <Text accessibilityRole="header" style={[styles.dayName, { color: colors.text }]}>
              {dayName(day)}
            </Text>
            {canAdd ? (
              <Step
                icon={{ ios: "plus", android: "add" }}
                label={`New page on ${dayName(day)}`}
                onPress={add}
              />
            ) : null}
          </View>
        </View>
      }
      renderItem={({ item }) => rowOf(item)}
      ListEmptyComponent={
        error || !isLoading ? (
          <Text style={[styles.empty, { color: colors.secondary }]}>
            {error
              ? `This view could not be read. ${error.message}`
              : search
                ? `No pages match “${search}” on this day`
                : "No pages on this day"}
          </Text>
        ) : (
          <Waiting>{rowOf(undefined)}</Waiting>
        )
      }
    />
  );
}

type StepProps = {
  icon: ComponentProps<typeof Icon>["name"];
  label: string;
  onPress: () => void;
};

function Step({ icon, label, onPress }: StepProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.step}
    >
      <Icon name={icon} size={16} weight="semibold" color={colors.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 96 },
  bar: { flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 8 },
  month: { flex: 1, fontSize: 20, fontWeight: "600" },
  step: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  today: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  todayText: { fontSize: 15, fontWeight: "500" },
  weekdays: { flexDirection: "row", paddingHorizontal: SIDE },
  weekday: { flex: 1, textAlign: "center", fontSize: 12, paddingVertical: 4 },
  day: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    marginTop: 8,
    paddingLeft: 20,
    paddingRight: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  dayName: { flex: 1, fontSize: 15, fontWeight: "600" },
  empty: { fontSize: 15, textAlign: "center", marginTop: 24, paddingHorizontal: 20 },
});
