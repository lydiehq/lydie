# AGENTS.md - @lydie/plugin-feedback

Built-in plugin: ways to send feedback.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Nothing is sent from the app: every route is a page or mail draft the person reads and
  submits. Fill in only the version, shell, workspace kind and system, never content, names or ids.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

Three commands (group "General"), in `commands.tsx`:

- `feedback.bug` "Report a bug": a new GitHub issue from `.github/ISSUE_TEMPLATE/bug_report.yml`,
  its `version` and `environment` fields filled in (`links.ts`, unit-tested).
- `feedback.idea` "Suggest an idea": a new discussion in the Ideas category.
- `feedback.email` "Email feedback": a mail draft to hello@lydie.co, the version under the message.

A status item in the sidebar footer (after "What's new") opens a menu of the three. The desktop
app's Help menu sends the same command ids (`apps/desktop/src/main/menus.ts`). URLs open with
`window.open`, which the desktop shell hands to the system browser or mail app.
