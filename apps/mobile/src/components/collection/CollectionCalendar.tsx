import { emptyDays } from "@lydie/contract/screens";
import type { CollectionRow as Row } from "@lydie/contract/screens";
import type { ComponentProps, RefObject } from "react";
import { useEffect, useImperativeHandle, useRef } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { BackEdge } from "@/components/collection/BackEdge";
import type { BodyProps } from "@/components/collection/body-props";
import { CalendarDays, weekHeight } from "@/components/collection/CalendarDays";
import { CollectionRow } from "@/components/collection/CollectionRow";
import { Waiting } from "@/components/collection/Waiting";
import { Icon } from "@/components/Icon";
import { listHeights } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

// Months (or weeks) either side of today's.
const REACH = 600;
const PAGES = Array.from({ length: 2 * REACH + 1 }, (_, i) => i - REACH);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SIDE = 12;

type Props = BodyProps<"calendar"> & {
  // Scrolls to a month or a week, for the screen.
  pager: RefObject<((period: number) => void) | null>;
};

export function CollectionCalendar(props: Props) {
  const { colors } = useTheme();
  if (props.body.days.length > 0) return <Calendar {...props} />;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      {props.head}
      <Text style={[styles.empty, { color: colors.secondary }]}>{props.body.message}</Text>
    </ScrollView>
  );
}

function Calendar(props: Props) {
  const { body, viewId, canEdit, menu, head, dispatch, onScrolled, pager } = props;
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const { mode, period, today, rows, selected, selectedLabel } = body;
  const scroll = useRef<FlatList<number>>(null);

  const height = listHeights(fontScale, body.hasValues).row;
  const perWeek = body.weekends ? 7 : 5;
  const gridHeight = weekHeight(fontScale) * (mode === "week" ? 1 : 6);

  const goTo = (next: number) => {
    if (Math.abs(next) > REACH) return;
    scroll.current?.scrollToIndex({
      index: next + REACH,
      animated: Math.abs(next - period) === 1,
    });
  };
  useImperativeHandle(pager, () => goTo);
  const pick = (day: string) => dispatch({ type: "pickDay", day });
  const add = () => dispatch({ type: "newPageOnDay" });

  useEffect(() => {
    collectionProbeHooks()?.calendar({
      viewId,
      isLoading: body.phase === "loading",
      days: Object.fromEntries(body.days.flatMap((d) => (d.count > 0 ? [[d.id, d.count]] : []))),
      selected,
      listed: rows.map((row) => row.title),
      pick,
      step: (by) => goTo(period + by),
      add,
    });
  });

  const rowOf = (row: Row | undefined) => (
    <CollectionRow
      row={row}
      check={body.check}
      hasValues={body.hasValues}
      height={height}
      canEdit={canEdit}
      dispatch={dispatch}
      menu={menu}
    />
  );

  return (
    <FlatList
      data={rows}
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
              {body.title}
            </Text>
            <Step
              icon={{ ios: "chevron.left", android: "chevron_left" }}
              label={mode === "week" ? "Previous week" : "Previous month"}
              onPress={() => goTo(period - 1)}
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
              onPress={() => goTo(period + 1)}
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
              ref={scroll}
              horizontal
              pagingEnabled
              data={PAGES}
              keyExtractor={String}
              initialScrollIndex={period + REACH}
              getItemLayout={(_, index) => ({ index, length: width, offset: width * index })}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              windowSize={3}
              showsHorizontalScrollIndicator={false}
              scrollEventThrottle={32}
              onScroll={({ nativeEvent }) =>
                dispatch({
                  type: "showPeriod",
                  period: Math.round(nativeEvent.contentOffset.x / width) - REACH,
                })
              }
              style={{ height: gridHeight }}
              renderItem={({ item }) => (
                <View style={{ width, paddingHorizontal: SIDE }}>
                  <CalendarDays
                    days={item === period ? body.days : emptyDays(body, item)}
                    perWeek={perWeek}
                    selected={item === period ? selected : null}
                    onPick={pick}
                  />
                </View>
              )}
            />
            <BackEdge />
          </View>
          <View style={[styles.day, { borderTopColor: colors.border }]}>
            <Text accessibilityRole="header" style={[styles.dayName, { color: colors.text }]}>
              {selectedLabel}
            </Text>
            {body.canAdd ? (
              <Step
                icon={{ ios: "plus", android: "add" }}
                label={`New page on ${selectedLabel}`}
                onPress={add}
              />
            ) : null}
          </View>
        </View>
      }
      renderItem={({ item }) => rowOf(item)}
      ListEmptyComponent={
        body.phase === "loading" ? (
          <Waiting>{rowOf(undefined)}</Waiting>
        ) : (
          <Text style={[styles.empty, { color: colors.secondary }]}>{body.message}</Text>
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
