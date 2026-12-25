import { Stack, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import type { TextInput } from "react-native";

import { Field, FormButton, Note } from "@/components/FormControls";
import { accountChanged } from "@/core/core";
import { signInFailure } from "@/core/session";
import { cloud, googleSignIn } from "@/core/session-native";
import { useTheme } from "@/theme";

type Step = { kind: "password" } | { kind: "code"; method: "app" | "backup" };

export default function SignInScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  // An expired session's account, which is most likely the one coming back.
  const [email, setEmail] = useState(() => cloud?.session.user()?.email ?? "");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [pending, setPending] = useState<"google" | "form" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const passwordField = useRef<TextInput>(null);
  // State is a render late for a second tap.
  const running = useRef(false);

  // `attempt` answers null when the person changed their mind.
  const run = async (kind: "google" | "form", attempt: () => Promise<unknown>) => {
    if (running.current || !cloud) return;
    running.current = true;
    setPending(kind);
    setError(null);
    const before = cloud.session.user()?.id ?? null;
    const failure = await attempt().then(
      async (user) => {
        if (!user) return null;
        await accountChanged(before);
        router.dismissTo("/account");
        return null;
      },
      (reason: unknown) => signInFailure(reason),
    );
    running.current = false;
    setPending(null);
    if (!failure) return;
    setCode("");
    if (failure.kind === "code-required") {
      setStep({ kind: "code", method: "app" });
      return;
    }
    if (failure.kind === "start-over") setStep({ kind: "password" });
    setError(failure.message);
  };

  if (!cloud) return null;
  const { session } = cloud;
  const signIn = () => void run("form", () => session.signIn({ email: email.trim(), password }));
  const verify = () => {
    if (step.kind === "code")
      void run("form", () => session.verifySignIn({ code, method: step.method }));
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Sign in to Lydie Cloud" }} />
      {step.kind === "password" ? (
        <>
          <FormButton
            title="Continue with Google"
            primary
            pending={pending === "google"}
            disabled={pending === "form"}
            onPress={() => void run("google", () => googleSignIn(session))}
          />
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
            disabled={pending === "google" || !email.trim() || !password}
            onPress={signIn}
          />
        </>
      ) : (
        <>
          <Note>
            {step.method === "app"
              ? "Enter the code from your authenticator app."
              : "Enter one of your backup codes."}
          </Note>
          <Field
            key={step.method}
            label="Code"
            value={code}
            onChangeText={setCode}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={step.method === "app" ? "one-time-code" : "off"}
            keyboardType={step.method === "app" ? "number-pad" : "default"}
            textContentType={step.method === "app" ? "oneTimeCode" : "none"}
            onSubmitEditing={verify}
          />
          <FormButton
            title="Continue"
            primary
            pending={pending === "form"}
            disabled={!code.trim()}
            onPress={verify}
          />
          <FormButton
            title={step.method === "app" ? "Use a backup code" : "Use the authenticator app"}
            disabled={pending !== null}
            onPress={() => {
              setCode("");
              setError(null);
              setStep({ kind: "code", method: step.method === "app" ? "backup" : "app" });
            }}
          />
        </>
      )}
      {error ? <Note>{error}</Note> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 12 },
});
