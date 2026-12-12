Schedule work once or on a repeat, and let bb run it while you do something else. An automation can start an agent thread with a prompt, or run a stored script on the bb server.

## What you get

- An Automations panel in the sidebar. Create, edit, pause, resume, and run automations there. Each automation shows its run history.
- The workspace Create form saves a paused schedule for the project's attached team, pinned to its selected revision. It uses the entry role's routing and project-default environment. Changing or detaching that team withholds Save until it is selected again; the form never changes the project's team attachment. Task text defaults to the entered name and can be edited before saving.
- Use `--manual` on create or update for manual runs only. This clears the next run and disables scheduling. Set a new schedule and resume to enable automatic runs again.
- Two schedule types. Use a cron expression with a timezone for repeating work. Use a date, or a delay such as `2h`, for one-shot work.
- Agent mode. Pick the provider, model, reasoning level, and permission mode. Start a new thread, re-prompt an existing thread, or create a new worktree for each run.
- Script mode. Store a bash, sh, node, or python3 script. Each run records stdout, stderr, and the exit code. A script that prints nothing is recorded as a silent tick.

## For agents

Agents get the `automations` skill and the `bb automation` command: `create`, `list`, `show`, `update`, `pause`, `resume`, `run`, `runs`, and `delete`. All commands accept `--json`. Threads that an automation starts cannot create automations.

Scripts run on the machine that hosts the bb server. New standard-project scripts use that host's project source when available; Personal and projects without one run in the plugin's shared script storage. Existing scripts run there until changed. A script can instead select an absolute server-host path, and its detail view shows the resolved directory. Agent runs use the providers you already have installed.

Assigned teams reuse the attached project team route with a pinned ID/revision.
The detail selector and CLI team flags share the typed automation execution
contract. Durable per-run payload/message IDs reconcile lost spawn responses
after restart without creating another occurrence request. A controller graph requires explicit server support for the attached revision.
Legacy graphs, stale revisions and missing support are blocked. Other unsupported or removed dependencies fail explicitly.
