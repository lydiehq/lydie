import type { AppApi } from "@lydie/plugin-api";
import { AlertRegular, BulbRegular, MailRegular } from "@lydie/plugin-api/ui";
import type { ReactNode } from "react";

import { bugReportUrl, emailUrl, type FeedbackContext, IDEAS_URL } from "./links.ts";

type FeedbackCommand = {
  id: string;
  title: string;
  icon: ReactNode;
  url: (c: FeedbackContext) => string;
};

// The desktop app's Help menu sends these ids too (`apps/desktop/src/main/menus.ts`).
export const FEEDBACK_COMMANDS: readonly FeedbackCommand[] = [
  { id: "feedback.bug", title: "Report a bug", icon: <AlertRegular />, url: bugReportUrl },
  { id: "feedback.idea", title: "Suggest an idea", icon: <BulbRegular />, url: () => IDEAS_URL },
  { id: "feedback.email", title: "Email feedback", icon: <MailRegular />, url: emailUrl },
];

export function feedbackContext(app: AppApi, userAgent: string): FeedbackContext {
  const about = app.services?.about;
  return {
    version: about?.version ?? null,
    shell: about?.shell ?? null,
    mode: app.workspace.mode,
    userAgent,
  };
}
