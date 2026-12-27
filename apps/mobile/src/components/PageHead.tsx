import type { PageHeadAction, PageHeadState } from "@lydie/contract/screens";
import { StyleSheet, Text, View } from "react-native";

import { PageCover } from "@/components/PageCover";
import { PageMark } from "@/components/PageMark";
import { PageTitle } from "@/components/PageTitle";
import { PropertiesHead } from "@/components/property/PropertiesHead";
import { useTheme } from "@/theme";

type Props = {
  pageId: string;
  state: PageHeadState;
  dispatch: (action: PageHeadAction) => void;
  autoFocus: boolean;
};

export function PageHead({ pageId, state, dispatch, autoFocus }: Props) {
  const { colors } = useTheme();
  const { cover, icon, content, canEdit, title } = state;
  return (
    <View>
      <PageCover pageId={pageId} cover={cover} />
      <View style={styles.head}>
        {icon ? (
          <PageMark properties={{ icon }} collection={content === "collection"} size={40} />
        ) : null}
        {canEdit ? (
          <PageTitle key={pageId} state={state} dispatch={dispatch} autoFocus={autoFocus} />
        ) : (
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        )}
        <PropertiesHead
          key={`${pageId} properties`}
          pageId={pageId}
          state={state}
          dispatch={dispatch}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 8 },
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4 },
});
