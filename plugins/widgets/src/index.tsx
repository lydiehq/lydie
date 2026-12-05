import { definePlugin } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";

import { isWidgetTarget } from "./parse.ts";
import { WidgetEmbed } from "./Widget.tsx";

const insert = (editor: Editor, target: string) =>
  editor.chain().focus().insertEmbed({ target }).run();

function nextNewYear(): string {
  return `${new Date().getFullYear() + 1}-01-01`;
}

export const widgetsPlugin = definePlugin({
  id: "widgets",
  name: "Widgets",
  description:
    "Small live cards for dashboard pages: a clock, how much of the year is gone, a countdown " +
    "and your life in weeks. Written as embeds like ![[countdown.widget#2026-12-24 Christmas]].",
  activate(ctx) {
    const links = ctx.links.register({
      id: "widget-embed",
      kind: "embed",
      order: 10,
      match: isWidgetTarget,
      component: WidgetEmbed,
    });
    const editor = ctx.editor.register({
      slashItems: [
        {
          id: "widgets.countdown",
          title: "Countdown",
          description: "Days until a date.",
          keywords: ["widget", "days", "until", "deadline", "launch"],
          group: "Widgets",
          run: (e: Editor) => insert(e, `countdown.widget#${nextNewYear()} New Year`),
        },
        {
          id: "widgets.progress",
          title: "Year progress",
          description: "How much of the year is gone. Also #month, #week or #day.",
          keywords: ["widget", "year", "progress", "percent"],
          group: "Widgets",
          run: (e: Editor) => insert(e, "progress.widget#year"),
        },
        {
          id: "widgets.clock",
          title: "Clock",
          description: "The time, the date and a greeting.",
          keywords: ["widget", "time", "date", "greeting"],
          group: "Widgets",
          run: (e: Editor) => insert(e, "clock.widget"),
        },
        {
          id: "widgets.life",
          title: "Life in weeks",
          description: "A square for every week of a 90-year life. Put your birthday after #.",
          keywords: ["widget", "life", "weeks", "memento", "mori"],
          group: "Widgets",
          run: (e: Editor) => insert(e, "life.widget#1990-01-01"),
        },
      ],
    });
    return () => {
      links();
      editor();
    };
  },
});

export default widgetsPlugin;
