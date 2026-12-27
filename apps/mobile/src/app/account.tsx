import type { WindowScope, WorkspaceSummary } from "@lydie/sync";
import { Stack, useRouter } from "expo-router";
import type { Href } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, Share, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ChoiceRow, FormButton, Note } from "@/components/FormControls";
import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { UpdateNeeded, useOutdated } from "@/components/UpdateNeeded";
import { LOCAL, openWorkspace, signOutHere } from "@/core/core";
import { syncLine, UnsentChangesError } from "@/core/hosted-workspace";
import type { HostedWorkspace, KeptText } from "@/core/hosted-workspace";
import { useAccount, useCore, useSyncStatus } from "@/core/react";
import { cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

type Listed =
  { kind: "loading" } | { kind: "loaded"; workspaces: WorkspaceSummary[] } | { kind: "failed" };

// Which notes the app shows: the ones on this phone, or a workspace of the signed-in account.
export default function AccountScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { hosted } = useCore();
  const account = useAccount();
  const status = useSyncStatus();
  const outdated = useOutdated();
  const [listed, setListed] = useState<Listed>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const leaving = useRef(false);
  const token = account.status === "signed-in" ? account.token : null;

  useEffect(() => {
    if (!token || !cloud) return;
    let stale = false;
    cloud.session.workspaces().then(
      (workspaces) => {
        if (!stale) setListed({ kind: "loaded", workspaces });
      },
      () => {
        if (!stale) setListed({ kind: "failed" });
      },
    );
    return () => {
      stale = true;
    };
  }, [token, attempt]);

  const choose = (scope: WindowScope) => {
    if (leaving.current) return;
    leaving.current = true;
    // Back on Home first: the screens are made again for the other workspace.
    router.dismissTo("/");
    openWorkspace(scope).catch(alertFailure("Could not switch"));
  };

  const signOut = (discard: boolean) => {
    if (leaving.current) return;
    leaving.current = true;
    setSigningOut(true);
    signOutHere({ discard })
      .catch((error: unknown) => {
        if (!(error instanceof UnsentChangesError)) {
          alertFailure("Could not sign out")(error);
          return;
        }
        Alert.alert(
          "Some changes have not been sent",
          "They are only on this phone. Signing out now deletes them.",
          [
            { text: "Stay signed in", style: "cancel" },
            {
              text: "Delete and sign out",
              style: "destructive",
              onPress: () => signOut(true),
            },
          ],
        );
      })
      .finally(() => {
        leaving.current = false;
        setSigningOut(false);
      });
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen options={{ title: "Workspaces" }} />
      <ChoiceRow
        mark={<Tile icon />}
        title="Notes on this phone"
        detail="Only here, never sent to Lydie Cloud"
        selected={!hosted}
        onPress={() => (hosted ? choose(LOCAL) : router.dismissTo("/"))}
      />
      {account.status === "signed-in" ? (
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.secondary }]}>
          Lydie Cloud
        </Text>
      ) : null}
      {account.status === "signed-in" && listed.kind === "loaded"
        ? listed.workspaces.map((workspace) => (
            <ChoiceRow
              key={workspace.id}
              title={workspace.name}
              mark={<Tile name={workspace.name} />}
              selected={hosted?.workspaceId === workspace.id}
              onPress={() =>
                hosted?.workspaceId === workspace.id
                  ? router.dismissTo("/")
                  : choose({ kind: "hosted", workspaceId: workspace.id })
              }
            />
          ))
        : null}
      <View style={styles.section}>
        {account.status === "signed-in" && listed.kind === "loading" ? <ActivityIndicator /> : null}
        {account.status === "signed-in" && listed.kind === "failed" && !outdated ? (
          <>
            <Note>Your workspaces could not be listed. Check your connection.</Note>
            <FormButton
              title="Try again"
              onPress={() => {
                setListed({ kind: "loading" });
                setAttempt(attempt + 1);
              }}
            />
          </>
        ) : null}
        {outdated ? <UpdateNeeded /> : null}
        {hosted && status && !outdated ? <Note>{syncLine(status)}</Note> : null}
        {hosted && status && status.rejected > 0 ? (
          <Refused onDismiss={() => hosted.dismissRejected()} />
        ) : null}
        {hosted ? <KeptTexts hosted={hosted} /> : null}
        {account.status === "signed-out" ? (
          <FormButton
            title="Sign in to Lydie Cloud"
            primary
            onPress={() => router.push("/sign-in")}
          />
        ) : (
          <>
            <Note>
              {account.status === "expired"
                ? `Your sign-in as ${account.user.email} has ended. Changes are kept on this phone until you sign in again.`
                : `Signed in as ${account.user.email}`}
            </Note>
            {account.status === "expired" ? (
              <FormButton title="Sign in again" primary onPress={() => router.push("/sign-in")} />
            ) : null}
            <FormButton title="Sign out" pending={signingOut} onPress={() => signOut(false)} />
            {account.status === "signed-in" ? (
              <FormButton
                title="Delete account…"
                disabled={signingOut}
                onPress={() => router.push("/delete-account")}
              />
            ) : null}
          </>
        )}
      </View>
      <ChoiceRow
        title="Sharing and widgets"
        detail="What other apps send to Lydie, and what its widgets show"
        onPress={() => router.push("/capture" as Href)}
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

// Writing on pages that are gone from this phone and that nobody else has. The share sheet copies it
// or puts it in another app.
function KeptTexts({ hosted }: { hosted: HostedWorkspace }) {
  const [kept, setKept] = useState<KeptText[]>([]);
  useEffect(() => {
    let stale = false;
    const read = () =>
      hosted.keptTexts().then(
        (texts) => {
          if (!stale) setKept(texts);
        },
        (error: unknown) => console.error("Reading kept texts", error),
      );
    void read();
    const off = hosted.onKept(() => void read());
    return () => {
      stale = true;
      off();
    };
  }, [hosted]);

  const remove = ({ documentId }: KeptText) =>
    Alert.alert("Delete this text?", "It is only on this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          hosted.discardText(documentId).then(
            () => setKept((texts) => texts.filter((text) => text.documentId !== documentId)),
            (error: unknown) => console.error("Deleting a kept text", error),
          );
        },
      },
    ]);

  return kept.map((item) => (
    <View key={item.documentId} style={styles.kept}>
      <Note>From a page that is gone, not sent: “{item.text.slice(0, 120)}”</Note>
      <FormButton
        title="Copy or share the text"
        onPress={() => void Share.share({ message: item.text })}
      />
      <FormButton title="Delete the text" onPress={() => remove(item)} />
    </View>
  ));
}

function Refused({ onDismiss }: { onDismiss: () => void }) {
  const { hosted } = useCore();
  const reasons = hosted?.rejected.get().map((change) => change.reason.message) ?? [];
  return (
    <>
      {[...new Set(reasons)].map((reason) => (
        <Note key={reason}>{reason}</Note>
      ))}
      <FormButton title="Dismiss" onPress={onDismiss} />
    </>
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
