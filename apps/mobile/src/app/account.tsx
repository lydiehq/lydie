import type { WorkspacesEffect } from "@lydie/contract/screens";
import { Stack, useRouter } from "expo-router";
import type { Href } from "expo-router";
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, View } from "react-native";

import { askFirst, showToast, unhandled, useEffects } from "@/components/effects";
import { ChoiceRow, FormButton, Note } from "@/components/FormControls";
import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { openStore, UpdateNeeded } from "@/components/UpdateNeeded";
import { useWorkspaces } from "@/core/account-hooks";
import { useTheme } from "@/theme";

// Which notes the app shows: the ones on this phone, or a workspace of the signed-in account.
export default function AccountScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { state, screen } = useWorkspaces();
  const { dispatch } = screen;
  const { workspaces, heading, loading, message, retry, update, sync, refused, kept } = state;
  const { account, signIn, canSignOut, signingOut, canDelete } = state;

  const perform = (effect: WorkspacesEffect) => {
    switch (effect.type) {
      case "goHome":
        router.dismissTo("/");
        return;
      case "signIn":
        router.push("/sign-in");
        return;
      case "deleteAccount":
        router.push("/delete-account");
        return;
      case "openCaptures":
        router.push("/capture" as Href);
        return;
      case "openStore":
        openStore();
        return;
      case "share":
        void Share.share({ message: effect.text });
        return;
      case "confirm":
        askFirst(effect, dispatch);
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen options={{ title: "Workspaces" }} />
      {workspaces.map(({ id, name, detail, selected }) => (
        <View key={id ?? "phone"}>
          <ChoiceRow
            mark={<Tile name={name} icon={id === null} />}
            title={name}
            detail={detail ?? undefined}
            selected={selected}
            onPress={() => dispatch({ type: "pickWorkspace", workspace: id })}
          />
          {id === null && heading ? (
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.secondary }]}>
              {heading}
            </Text>
          ) : null}
        </View>
      ))}
      <View style={styles.section}>
        {loading ? <ActivityIndicator /> : null}
        {message ? <Note>{message}</Note> : null}
        {retry ? <FormButton title={retry} onPress={() => dispatch({ type: "retry" })} /> : null}
        {update ? (
          <UpdateNeeded update={update} onPress={() => dispatch({ type: "update" })} />
        ) : null}
        {sync ? <Note>{sync}</Note> : null}
        {refused ? (
          <>
            {refused.reasons.map((reason) => (
              <Note key={reason}>{reason}</Note>
            ))}
            <FormButton
              title={refused.button}
              onPress={() => dispatch({ type: "dismissRefused" })}
            />
          </>
        ) : null}
        {kept.map(({ id, text }) => (
          <View key={id} style={styles.kept}>
            <Note>{text}</Note>
            <FormButton
              title="Copy or share the text"
              onPress={() => dispatch({ type: "shareText", text: id })}
            />
            <FormButton
              title="Delete the text"
              onPress={() => dispatch({ type: "deleteText", text: id })}
            />
          </View>
        ))}
        {account ? <Note>{account}</Note> : null}
        {signIn ? (
          <FormButton title={signIn} primary onPress={() => dispatch({ type: "signIn" })} />
        ) : null}
        {canSignOut ? (
          <FormButton
            title="Sign out"
            pending={signingOut}
            onPress={() => dispatch({ type: "signOut" })}
          />
        ) : null}
        {canDelete ? (
          <FormButton
            title="Delete account…"
            disabled={signingOut}
            onPress={() => dispatch({ type: "deleteAccount" })}
          />
        ) : null}
      </View>
      <ChoiceRow
        title="Sharing and widgets"
        detail="What other apps send to Lydie, and what its widgets show"
        onPress={() => dispatch({ type: "openCaptures" })}
      />
    </ScrollView>
  );
}

function Tile({ name = "", icon = false }: { name?: string; icon?: boolean }) {
  const { colors } = useTheme();
  return (
    <View accessible={false} style={[styles.tile, { backgroundColor: colors.pressed }]}>
      {icon ? (
        <Icon
          name={{ ios: "iphone", android: "smartphone" }}
          size={18}
          color={colors.secondary}
          most={1.4}
        />
      ) : (
        <Text allowFontScaling={false} style={[styles.initial, { color: colors.secondary }]}>
          {Array.from(name.trim())[0]?.toUpperCase()}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingVertical: 8, paddingHorizontal: ROW.inset },
  heading: {
    fontSize: 14,
    fontWeight: "600",
    paddingHorizontal: ROW.pad,
    paddingTop: 16,
    paddingBottom: 4,
  },
  tile: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  initial: { fontSize: 15, fontWeight: "600" },
  section: { paddingHorizontal: ROW.pad, paddingVertical: 20, gap: 12 },
  kept: { gap: 8 },
});
