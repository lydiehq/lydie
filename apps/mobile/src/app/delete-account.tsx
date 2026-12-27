import type { DeleteAccountEffect } from "@lydie/contract/screens";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text } from "react-native";

import { AppleButton } from "@/components/AppleButton";
import { askFirst, unhandled, useEffects } from "@/components/effects";
import { Field, FormButton, Note } from "@/components/FormControls";
import { openStore, UpdateNeeded } from "@/components/UpdateNeeded";
import { useDeleteAccount } from "@/core/account-hooks";
import { cloud } from "@/core/session-native";
import type { Cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

export default function DeleteAccountScreen() {
  return cloud ? <DeleteAccount account={cloud} /> : null;
}

function DeleteAccount({ account }: { account: Cloud }) {
  const router = useRouter();
  const { colors } = useTheme();
  const { state, screen } = useDeleteAccount(account);
  const { dispatch } = screen;
  const { notes, phase, message, retry, update, provider, button, pending, error } = state;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const isIncomplete = (state.password && !password) || (state.code !== null && !code.trim());

  const perform = (effect: DeleteAccountEffect) => {
    switch (effect.type) {
      case "goHome":
        router.dismissTo("/");
        return;
      case "deleted":
        Alert.alert(effect.message, effect.detail);
        return;
      case "openStore":
        openStore();
        return;
      case "confirm":
        askFirst(effect, dispatch);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform, ["deleted"]);

  if (notes.length === 0) return null;
  const run = () =>
    dispatch({
      type: "deleteAccount",
      ...(state.password ? { password } : {}),
      ...(state.code === null ? {} : { code }),
    });
  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Delete account" }} />
      {notes.map((note) => (
        <Note key={note}>{note}</Note>
      ))}
      {update ? (
        <UpdateNeeded update={update} onPress={() => dispatch({ type: "update" })} />
      ) : null}
      {phase === "loading" ? <ActivityIndicator /> : null}
      {state.password ? (
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
        />
      ) : null}
      {state.code ? (
        <Field
          label={state.code}
          value={code}
          onChangeText={setCode}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
        />
      ) : null}
      {message ? <Note>{message}</Note> : null}
      {retry ? <FormButton title={retry} onPress={() => dispatch({ type: "retry" })} /> : null}
      {phase !== "ready" ? null : provider === "apple" ? (
        <AppleButton pending={pending} disabled={isIncomplete} onPress={run} />
      ) : (
        <FormButton title={button} pending={pending} disabled={isIncomplete} onPress={run} />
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
