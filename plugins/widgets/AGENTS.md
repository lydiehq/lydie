# AGENTS.md - @lydie/plugin-widgets

Built-in plugin: small live cards for dashboard pages, written as embeds named like files.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react` and files inside this plugin). `client/scripts/check-boundaries.ts`
is authoritative and runs in CI.

## Rules

- **The document holds only the embed.** A widget is `![[<name>.widget#<argument>]]`; nothing else
  is stored, so another Markdown tool shows a missing file with a readable name. Unknown names and
  wrong arguments show what Lydie can draw instead, never an error.
- `parse.ts` is pure (no DOM; `now` is passed in) and unit-tested.
- Each widget is a card of its own (`data-embed-card`, the same look as a collection's chart
  card), so the editor draws no box around it and widgets sit in columns side by side.

## What it does

- `links` embed renderer `widget-embed` (`*.widget` targets, `parse.ts` `isWidgetTarget`):
  `clock.widget` (greeting, time, date), `progress.widget#year|month|week|day` (share of the period
  gone, as segments: months, days, days, hours), `countdown.widget#YYYY-MM-DD Label` (days until,
  "today", or days since), `life.widget#YYYY-MM-DD [years]` (a column per year, a square per week,
  the weeks lived filled and this week marked; 90 years by default).
- Slash items in the group "Widgets": Countdown, Year progress, Clock, Life in weeks.

Not done: editing the argument in place (the embed's target is edited as text), weather and
other widgets that need the network.
