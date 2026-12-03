Tell every agent on this bb host the things you would otherwise repeat in each thread. Examples: your coding conventions, the tools you prefer, and the projects it should know about.

## What you get

- One text field in Settings, up to 32,768 characters.
- The text is added to the instructions of every agent task on this host, for every provider and every project.
- Changes apply to the next task. You do not restart anything.

## How it works

Write the instructions as plain text or Markdown. Leave the field empty to add nothing. bb appends your text to the instructions it already gives the agent.

## For agents and scripts

Use the `bb instructions` command:

- `bb instructions get` prints the current text.
- `bb instructions set <text...>` replaces it.
- `bb instructions clear` removes it.

Add `--json` for machine-readable output.

## First launch and updates

After initial setup, the IDE displays the full current instructions for review.
The optional update reminder is off by default. When enabled it shows the
instructions once for each different IDE version. Review state is stored on the
IDE server and survives restarts and browser changes. The Edit button opens the
plugin settings; accepting the window does not alter the instruction text.

CLI: `bb instructions review-status --json` reads review state, and
`bb instructions review --version <version> [--remind] --json` acknowledges it.
The SDK uses plugin RPC `review.get` and `review.acknowledge` with
`{version, remindOnUpdate}`. The regular plugin setting can also toggle reminders.
