import { definePlugin } from "@lydie/plugin-api";
import type { ViewProps } from "@lydie/plugin-api";
import { CheckCircleRegular } from "@lydie/plugin-api/ui";
import { lazy, Suspense } from "react";

const TASKS_PATH = "/tasks";

// The value views it shares with collections stay out of the startup chunk.
const load = () => import("./TasksView.tsx");
const View = lazy(() => load().then((m) => ({ default: m.TasksView })));

function LazyTasksView(props: ViewProps) {
  return (
    <Suspense fallback={null}>
      <View {...props} />
    </Suspense>
  );
}

export const tasksPlugin = definePlugin({
  id: "tasks",
  name: "Tasks",
  description: "A page for your tasks. They are kept as pages in a collection.",
  optIn: true,
  adminOnly: true,
  activate(ctx) {
    ctx.views.register({
      path: TASKS_PATH,
      component: LazyTasksView,
      title: "Tasks",
      icon: <CheckCircleRegular />,
      preload: () => load().then(() => {}),
    });
    ctx.navigation.register({
      id: "tasks",
      title: "Tasks",
      icon: <CheckCircleRegular />,
      path: TASKS_PATH,
      order: 10,
    });
    ctx.commands.register({
      id: "tasks.open",
      title: "Go to tasks",
      icon: <CheckCircleRegular />,
      group: "Navigation",
      run: ({ app }) => app.open(TASKS_PATH),
    });
  },
});

export default tasksPlugin;
