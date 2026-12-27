import type { ChangelogEntry } from "../types.ts";

export const yourAccount: ChangelogEntry = {
  id: "your-account",
  date: "2026-12-14",
  title: "Sign in with Google, reset your password",
  summary:
    "The desktop app's start screen now signs you in to Lydie Cloud with Google, or with your email and password. If you forget your password, reset it from the sign-in screen.",
  sections: [
    {
      paragraphs: [
        "You can change your password in Settings, and sign out your other devices at the same time. The owner of a cloud workspace can delete it under Settings → General, and you can delete your account from the Account page.",
      ],
    },
  ],
};
