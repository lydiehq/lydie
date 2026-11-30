// Feedback: report a bug (a GitHub issue form), suggest an idea (GitHub Discussions) or email us,
// from the sidebar footer, the command palette and the desktop app's Help menu. Nothing is sent
// from the app itself: each opens a page or a mail draft the person submits.
import { definePlugin } from "@lydie/plugin-api";

import { FEEDBACK_COMMANDS, feedbackContext } from "./commands.tsx";
import { FeedbackButton } from "./FeedbackButton.tsx";

export const feedbackPlugin = definePlugin({
  id: "feedback",
  name: "Feedback",
  description: "Report a bug, suggest an idea or email the Lydie team.",
  activate(ctx) {
    for (const command of FEEDBACK_COMMANDS) {
      ctx.commands.register({
        id: command.id,
        title: command.title,
        icon: command.icon,
        group: "General",
        bindable: false,
        run: ({ app }) => {
          const url = command.url(feedbackContext(app, navigator.userAgent));
          // The desktop shell hands this to the system browser or mail app.
          window.open(url, "_blank", "noopener,noreferrer");
        },
      });
    }
    // After the changelog's "?" (order -10), before the sync state.
    ctx.statusBar.register({ id: "feedback", align: "left", order: -9, component: FeedbackButton });
  },
});

export default feedbackPlugin;
