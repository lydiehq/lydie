import { LydieError } from "@lydie/contract";
import type { Operations } from "@lydie/contract";

import type { Handlers } from "../runtime.ts";
import { unsupported } from "./doc.ts";

export const reminderHandlers: Handlers<Operations> = {
  async "reminder.list"(ctx, input) {
    const reminders = ctx.tx.reminders ?? unsupported("Reminders");
    return {
      reminders: await reminders.list(input.workspaceId, {
        includeDismissed: input.includeDismissed,
      }),
    };
  },

  async "reminder.dismiss"(ctx, input) {
    const reminders = ctx.tx.reminders ?? unsupported("Reminders");
    const existing = await reminders.get(input.id);
    if (!existing) throw new LydieError("not_found", `Reminder ${input.id} not found`);
    if (Boolean(existing.dismissedAt) === input.dismissed) return existing;
    const dismissedAt = input.dismissed ? ctx.now : null;
    await reminders.setDismissed(existing.id, dismissedAt);
    ctx.inverse("reminder.dismiss", { id: existing.id, dismissed: !input.dismissed });
    return { ...existing, dismissedAt };
  },
};
