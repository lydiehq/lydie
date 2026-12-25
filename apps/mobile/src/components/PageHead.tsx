import type { DatabaseDefinition, Document } from "@lydie/contract";
import { StyleSheet, Text, View } from "react-native";

import { PageCover } from "@/components/PageCover";
import { PageMark } from "@/components/PageMark";
import { PageTitle } from "@/components/PageTitle";
import { PropertiesHead } from "@/components/property/PropertiesHead";
import { useTheme } from "@/theme";

type Props = {
  page: Document;
  collection: boolean;
  // The collection the page is in, whose properties it has.
  parent: DatabaseDefinition | undefined;
  autoFocus: boolean;
  readOnly?: boolean;
  // How many properties show at most.
  limit?: number;
};

export function PageHead({ page, collection, parent, autoFocus, readOnly = false, limit }: Props) {
  const { colors } = useTheme();
  return (
    <View>
      <PageCover page={page} />
      <View style={styles.head}>
        {page.properties.icon ? (
          <PageMark properties={page.properties} collection={collection} size={40} />
        ) : null}
        {readOnly ? (
          <Text style={[styles.title, { color: colors.text }]}>{page.title}</Text>
        ) : (
          <PageTitle key={page.id} page={page} autoFocus={autoFocus} />
        )}
        {parent ? (
          <PropertiesHead
            key={page.id}
            definition={parent}
            page={page}
            readOnly={readOnly}
            limit={limit}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12, gap: 8 },
  title: { fontSize: 30, lineHeight: 37, fontWeight: "700", letterSpacing: -0.4 },
});
