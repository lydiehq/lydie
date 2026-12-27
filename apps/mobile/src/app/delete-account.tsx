import { Stack, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text } from "react-native";

import { AppleButton } from "@/components/AppleButton";
import { Field, FormButton, Note } from "@/components/FormControls";
import { UpdateNeeded, useOutdated } from "@/components/UpdateNeeded";
import { confirmationFor, deleteAccount, deletionFailure } from "@/core/account-data";
import type { Confirmation, Proof } from "@/core/account-data";
import { accountChanged, signOutHere } from "@/core/core";
import { useAccount } from "@/core/react";
import { appleSignIn, cloud, googleSignIn, hasAppleSignIn } from "@/core/session-native";
import type { Cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

type Asked =
  { kind: "asking" } | { kind: "offline" } | { kind: "ready"; confirmation: Confirmation };

async function confirmAs(
  account: Cloud,
  userId: string,
  confirmation: Confirmation,
  password: string,
): Promise<Proof | null> {
  const again = { sameUserAs: userId };
  switch (confirmation) {
    case "password":
      return { password };
    case "apple": {
      const signedIn = await appleSignIn(account, again);
      if (!signedIn) return null;
      const { authorizationCode } = signedIn;
      return authorizationCode ? { appleAuthorizationCode: authorizationCode } : {};
    }
    case "google":
      return (await googleSignIn(account, again)) ? {} : null;
    case null:
      return {};
  }
}

async function leave(userId: string) {
  await accountChanged(userId);
  await signOutHere();
}

export default function DeleteAccountScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const account = useAccount();
  const outdated = useOutdated();
  const [asked, setAsked] = useState<Asked>({ kind: "asking" });
  const [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // State is a render late for a second tap.
  const running = useRef(false);
  const isSignedIn = account.status === "signed-in";

  // Also what finds out that there is no connection, before anything is asked.
  useEffect(() => {
    if (!isSignedIn || !cloud) return;
    let stale = false;
    cloud.session.signInMethods().then(
      (methods) => {
        if (stale) return;
        setAsked({ kind: "ready", confirmation: confirmationFor(methods, hasAppleSignIn) });
      },
      () => {
        if (!stale) setAsked({ kind: "offline" });
      },
    );
    return () => {
      stale = true;
    };
  }, [isSignedIn, attempt]);

  // Deleted, or the sign-in ended: this screen is about an account that is signed in.
  useEffect(() => {
    if (!isSignedIn) router.dismissTo("/");
  }, [isSignedIn, router]);

  if (!cloud || account.status !== "signed-in") return null;
  const here = cloud;
  const { user } = account;
  const confirmation = asked.kind === "ready" ? asked.confirmation : null;
  const twoFactor = user.twoFactorEnabled === true;
  const incomplete = (confirmation === "password" && !password) || (twoFactor && !code.trim());

  const run = () => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError(null);
    deleteAccount({
      session: here.session,
      kv: here.kv,
      confirm: () => confirmAs(here, user.id, confirmation, password),
      ...(twoFactor ? { code } : {}),
      leave,
    })
      .then(
        (deleted) => {
          if (deleted) {
            Alert.alert(
              "Your account was deleted",
              "Everything from Lydie Cloud is gone from this phone. The notes on this phone are still here.",
            );
          }
        },
        (reason: unknown) => setError(deletionFailure(reason)),
      )
      .finally(() => {
        running.current = false;
        setPending(false);
      });
  };
  const ask = () => {
    if (running.current || incomplete) return;
    Alert.alert("Delete your account?", "This cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete account", style: "destructive", onPress: run },
    ]);
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Delete account" }} />
      <Note>
        {user.email} is deleted, with the cloud workspaces only you are in, your sign-ins, API
        tokens, connected apps and backups. This cannot be undone.
      </Note>
      <Note>
        You leave the workspaces you share with others, and your private pages there are deleted.
        Pages you wrote for others stay. If you own a workspace with other members, transfer it or
        delete it first.
      </Note>
      <Note>
        On this phone, everything from Lydie Cloud goes, also changes that were not sent. The notes
        on this phone are not part of the account and stay until you delete them yourself.
      </Note>
      {outdated ? (
        <UpdateNeeded />
      ) : asked.kind === "asking" ? (
        <ActivityIndicator />
      ) : asked.kind === "offline" ? (
        <>
          <Note>
            Lydie could not be reached. Deleting your account needs a connection, so nothing was
            deleted.
          </Note>
          <FormButton
            title="Try again"
            onPress={() => {
              setAsked({ kind: "asking" });
              setAttempt(attempt + 1);
            }}
          />
        </>
      ) : (
        <>
          {confirmation === "password" ? (
            <Field
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
            />
          ) : null}
          {twoFactor ? (
            <Field
              label="Code from your authenticator app, or a backup code"
              value={code}
              onChangeText={setCode}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
            />
          ) : null}
          {confirmation === "apple" || confirmation === "google" ? (
            <Note>Sign in once more to delete the account.</Note>
          ) : null}
          {confirmation === "apple" ? (
            <AppleButton pending={pending} disabled={incomplete} onPress={ask} />
          ) : (
            <FormButton
              title={confirmation === "google" ? "Continue with Google" : "Delete account"}
              pending={pending}
              disabled={incomplete}
              onPress={ask}
            />
          )}
        </>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={[styles.error, { color: colors.danger }]}>
          {error}
        </Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 12 },
  error: { fontSize: 15, lineHeight: 20 },
});
