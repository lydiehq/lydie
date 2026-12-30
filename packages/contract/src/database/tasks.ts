import type { OwnedPlanInput, OwnerKey } from "./owned.ts";

export const TASKS_OWNER: OwnerKey = { plugin: "tasks", key: "tasks" };

export const TASKS_PLAN: OwnedPlanInput = {
  title: "Tasks",
  viewType: "list",
  properties: [
    { role: "status", name: "Status", type: "status", key: "status" },
    { role: "due", name: "Due", type: "date", key: "due" },
    {
      role: "priority",
      name: "Priority",
      type: "select",
      key: "priority",
      config: {
        options: [
          { name: "P1", color: "red" },
          { name: "P2", color: "orange" },
          { name: "P3", color: "blue" },
          { name: "P4", color: "gray" },
        ],
      },
    },
    { role: "completed", name: "Completed", type: "date", key: "completed" },
  ],
};
