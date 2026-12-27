import { queries } from "@lydie/store";
import { useEffect, useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { Note } from "@/components/FormControls";
import { publishPages, widgetShowsTitles } from "@/core/capture-native";
import { WIDGET_PAGES, widgetPages } from "@/core/capture-widget";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

export function WidgetTitles() {
  const { store, tree, workspaceId, hosted } = useCore();
  const { colors } = useTheme();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void widgetShowsTitles().then(setOn);
  }, []);

  const change = async (titles: boolean) => {
    setOn(titles);
    const opened = tree.opened();
    const [known, changed] = await Promise.all([
      store.query(queries.documentsById(opened.slice(0, 2 * WIDGET_PAGES).map(({ id }) => id))),
      store.query(queries.recent(workspaceId, { limit: 2 * WIDGET_PAGES })),
    ]);
    const pages = widgetPages(opened, known, changed);
    await publishPages({ hosted: hosted !== null, pages }, titles);
  };

  return (
    <View style={styles.setting}>
      <View style={styles.row}>
        <Text style={[styles.label, { color: colors.text }]}>Page titles in widgets</Text>
        <Switch
          accessibilityLabel="Page titles in widgets"
          disabled={on === null}
          value={on ?? true}
          onValueChange={(titles) => void change(titles).catch(alertFailure("That did not work"))}
        />
      </View>
      <Note>The titles of the pages you opened last, on your Home Screen. Never their text.</Note>
    </View>
  );
}

const styles = StyleSheet.create({
  setting: { gap: 4, paddingTop: 8 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 12 },
  label: { flex: 1, fontSize: 17 },
});
