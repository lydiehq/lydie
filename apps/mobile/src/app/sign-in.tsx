import type { SignInEffect } from "@lydie/contract/screens";
import { Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import type { TextInput } from "react-native";

import { AppleButton } from "@/components/AppleButton";
import { unhandled, useEffects } from "@/components/effects";
import { Field, FormButton, Note } from "@/components/FormControls";
import { openStore, UpdateNeeded } from "@/components/UpdateNeeded";
import { useSignIn } from "@/core/account-hooks";
import { cloud } from "@/core/session-native";
import type { Cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

export default function SignInScreen() {
  return cloud ? <SignIn account={cloud} /> : null;
}

// What is typed stays in the fields here: it goes to the core only to sign in.
function SignIn({ account }: { account: Cloud }) {
  const router = useRouter();
  const { colors } = useTheme();
  const { state, screen } = useSignIn(account);
  const { dispatch } = screen;
  const { step, providers, note, pending, other, error, update } = state;
  const [email, setEmail] = useState(state.email);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const passwordField = useRef<TextInput>(null);

  const perform = (effect: SignInEffect) => {
    switch (effect.type) {
      case "signedIn":
        router.dismissTo("/account");
        return;
      case "clearCode":
        setCode("");
        return;
      case "openStore":
        openStore();
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  const signIn = () => dispatch({ type: "signIn", email, password });
  const verify = () => dispatch({ type: "verify", code });

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Sign in to Lydie Cloud" }} />
      {step === "password" ? (
        <>
          {update ? (
            <UpdateNeeded update={update} onPress={() => dispatch({ type: "update" })} />
          ) : null}
          {providers.map((provider) =>
            provider === "apple" ? (
              <AppleButton
                key={provider}
                pending={pending === "apple"}
                disabled={pending !== null}
                onPress={() => dispatch({ type: "useProvider", provider })}
              />
            ) : (
              <FormButton
                key={provider}
                title="Continue with Google"
                pending={pending === "google"}
                disabled={pending !== null}
                onPress={() => dispatch({ type: "useProvider", provider })}
              />
            ),
          )}
          <Note>Or with your email and password:</Note>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
            textContentType="username"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordField.current?.focus()}
          />
          <Field
            ref={passwordField}
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="current-password"
            textContentType="password"
            returnKeyType="go"
            onSubmitEditing={signIn}
          />
          <FormButton
            title="Sign in"
            pending={pending === "form"}
            disabled={pending !== null || !email.trim() || !password}
            onPress={signIn}
          />
        </>
      ) : (
        <>
          <Note>{note}</Note>
          <Field
            key={step}
            label="Code"
            value={code}
            onChangeText={setCode}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={step === "code" ? "one-time-code" : "off"}
            keyboardType={step === "code" ? "number-pad" : "default"}
            textContentType={step === "code" ? "oneTimeCode" : "none"}
            onSubmitEditing={verify}
          />
          <FormButton
            title="Continue"
            primary
            pending={pending === "form"}
            disabled={!code.trim()}
            onPress={verify}
          />
          {other ? (
            <FormButton
              title={other}
              disabled={pending !== null}
              onPress={() => dispatch({ type: "useOther" })}
            />
          ) : null}
        </>
      )}
      {error ? <Note>{error}</Note> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 12 },
});
