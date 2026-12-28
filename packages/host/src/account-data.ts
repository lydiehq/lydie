// Deleting the account from the phone: what confirms it, the server's answer, and what goes from
// here. Free of React Native.
import { createSignedOutUsers, isApiError } from "@lydie/sync";
import type { KeyValueStorage, Session } from "@lydie/sync";

import { signInFailure } from "./session.ts";

// What shows that the person asking is the account's owner: the password, or, for an account without
// one, signing in again with its provider. Apple before Google: only a sign-in just made lets the
// server end Apple's side too. Null: none this phone can ask for.
export type Confirmation = "password" | "apple" | "google" | null;

export function confirmationFor(methods: readonly string[], hasApple: boolean): Confirmation {
  if (methods.includes("credential")) return "password";
  if (hasApple && methods.includes("apple")) return "apple";
  return methods.includes("google") ? "google" : null;
}

export type Proof = { password?: string; appleAuthorizationCode?: string };

// Why the server did not delete the account, in plain words.
export class DeletionError extends Error {
  override readonly name = "DeletionError";
}

// False when the person changed their mind. Until the server has said yes, nothing here changes.
export async function deleteAccount(options: {
  session: Pick<Session, "user" | "deleteAccount">;
  kv: KeyValueStorage;
  // Null: the person closed the sign-in.
  confirm: () => Promise<Proof | null>;
  code?: string;
  // Opens the notes on this phone and removes the copies of accounts that left.
  leave: (userId: string) => Promise<void>;
}): Promise<boolean> {
  const { session, kv, confirm, leave } = options;
  const user = session.user();
  if (!user) return false;
  const proof = await confirm();
  if (!proof) return false;
  const code = options.code?.replace(/\s+/g, "");
  try {
    await session.deleteAccount({ ...proof, ...(code ? { code } : {}) });
  } catch (error) {
    throw new DeletionError(refusal(error));
  }
  try {
    await createSignedOutUsers(kv).add(user.id, { deleted: true });
    await leave(user.id);
  } catch (error) {
    // The account is gone all the same. The next start removes what is left.
    console.warn("Removing a deleted account's copy", error);
  }
  return true;
}

function refusal(error: unknown): string {
  if (!isApiError(error)) return "Your account was not deleted. Try again.";
  if (error.outdated) return "This version of Lydie is too old. Update the app.";
  // The server may have done it all the same.
  if (error.kind === "network") {
    return "Lydie did not answer, so your account may or may not have been deleted. Check your connection and try again.";
  }
  switch (error.code) {
    case "password_required":
      return "Enter your password.";
    case "invalid_password":
      return "That password is not right.";
    case "code_required":
      return "Enter a code from your authenticator app, or a backup code.";
    case "invalid_code":
      return "That code is not right.";
    case "reauthenticate":
      return "For your safety, sign out and sign in again, then delete your account within 10 minutes.";
    case "conflict":
      return `${error.body?.message ?? "You own a workspace with other members"}. Transfer ownership to another member, or delete the workspace, first. Both are in Lydie on a computer.`;
    case "forbidden":
      return error.body?.message ?? "The server refused to delete your account.";
    default:
      return "Your account was not deleted. Try again in a moment.";
  }
}

// What the screen says about a failed `deleteAccount`: the deletion's, or the sign-in's before it.
export function deletionFailure(error: unknown): string {
  if (error instanceof DeletionError) return error.message;
  const failure = signInFailure(error);
  return failure.kind === "code-required" ? "Signing in did not work. Try again." : failure.message;
}
