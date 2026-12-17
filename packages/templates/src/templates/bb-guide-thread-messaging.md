---
kind: instruction
title: bb Guide — Thread messaging
summary: Command reference for thread messages, ownership, interactions, and queued messages.
intent: Document how agents talk to threads and manage their queues.
editingNotes: Keep flags accurate against the CLI implementation. Run the json-flag-enforcement and command-output tests after changes.
---
Thread messaging

Messaging commands require an explicit thread ID or --self.

Messaging:

  bb thread tell <id> <message>            Send a follow-up message
  bb thread tell <id> --message-file <path>
                                           Read the message from a file; `-` reads stdin. Use this for
                                           multi-line or Markdown messages: inside double quotes the
                                           shell runs `backticks` and $(...) before bb sees them
    --mode <mode>                          Message mode: steer (default), queue, or auto
    --model <model>                        Model override for this turn
    --reasoning-level <level>              Reasoning level override
    --plan                                 Send the message as the provider's /plan action
    --send-at <when>                       Dispatch at an ISO 8601 timestamp or a duration from now (30s, 10m, 2h, 7d)
    --compact-first                        Compact the idle thread's context, then send when compaction finishes
    --file <path>                          CLI-local absolute path, file: URL, or uploaded file path
    --image <path>                         CLI-local absolute path, file: URL, or uploaded image path
    --client-mutation-id <id>               Stable submission identity for an exact retry
    --client-message-id <id>                Stable message identity; supply both flags together

  In a project with an attached team, ordinary messages use that team. The
  server freezes the selected definition, accounts and placement when it
  accepts the source. Later team changes affect only later submissions.
  auto, queue, scheduled sends and steer all preserve the ordinary queue;
  steer becomes a deferred next team request, without steering the origin's
  native provider. The origin may remain native-idle while the team is active;
  read its separate team status or bb project team destination <id>.
  Omit native model/reasoning overrides unless they match the entry role.

  Tell, spawn and queue create generate message identities when omitted. For
  retry replay across CLI invocations, reuse --client-mutation-id and
  --client-message-id with the same source and options. A lost response is not
  a reason to submit the same work with new identities.

  Without an attached team, tell steers by default, delivering the message immediately into the active
  turn. Use --mode queue for non-urgent follow-ups that can wait until the agent
  is free; --mode auto steers a live turn and starts a new one on an idle
  thread. Input sent while a turn is starting stays in the queue with
  `waitingOn: turn-starting`; `turn/started` wakes it and steers it into that
  turn. A target that is awaiting user interaction (an open question or
  approval) cannot take a prompt; tell then adds the message to the thread's
  queue and dispatches it once the interaction settles. That outcome is not a
  failure, so do not resend. `--json` reports `delivery` as `sent` or `queued`.
  A sent answer carries `messageSequence`, the thread event sequence of the
  delivered message (a timeline whose `maxSeq` reaches it already shows the
  message), or null when nothing was recorded, such as `/clear`. A queued answer
  carries the complete row as `queuedMessage`, including its `id`, `waitingOn`,
  and `sendAt`. A deferred message waits for a thread
  that failed while it was deferred, and delivers when the thread is retried.

  --plan sends the same structured /plan command the composer's plan action
  sends, so the agent proposes a plan for approval before executing (Claude
  Code and Codex threads). Providers without a declared plan action reject
  --plan with an error for both spawn and tell. Plain "/plan ..." text is not
  recognized; it reaches the provider as literal text. Approve or deny the proposed plan with
  `bb thread interactions`; `bb thread cancel-plan` leaves Plan mode early.
  SDK callers build the same input with
  `createBuiltinPlanCommandTextInput(text)` from `@bb/sdk` and pass it as
  `input` to `threads.spawn` or `threads.send`.

Ownership:

  bb thread update [id]                    Update thread metadata
    --self                                 Target current thread
    --title <title>                        Set title
    --parent-thread <id>                   Assign to a parent thread
    --clear-parent-thread                  Remove parent assignment
    --section <id>                         Move into a section
    --clear-section                        Remove section assignment
    --model <model>                        Set the sticky model for the next and later turns
    --reasoning-level <level>              Set the sticky reasoning level (provider-dependent)
    --visibility <visibility>              Set visible or hidden
    --parent-notifications <value>         Set auto, stuck, or off (applies to later outcomes)

  Clearing a parent inherits the former parent's section unless --section or
  --clear-section is also supplied. Children released by environment archiving
  also inherit their former parent's section.

  Model and reasoning updates stay within the thread's current provider. BB
  validates them against that provider's current model catalog, applies them on
  the next turn, and keeps using them on later turns until changed.

  bb thread regenerate-title [id]          Replace the title with a generated one
    --self                                 Target current thread

  regenerate-title asks the thread-title AI service (Settings → AI services)
  for a title built from the thread's first task message, its latest user
  messages, and the agent's latest replies, written in the task's language. It
  replaces the current title, including one set by hand, unless that title
  still fits. The title is kept when no service is available or generation
  fails, and the error says why. bb never regenerates on its own.
  SDK: `threads.experimental_regenerateTitle({ threadId })`.

  bb thread read [id]                      Mark read
  bb thread unread [id]                    Mark unread
  bb thread reorder-pinned <id> [--after <id>] [--before <id>]

Interactions:

  bb thread interactions list [id]         List a thread's pending and past interactions
  bb thread interactions show <interaction-id> [id]
                                           Show one interaction (approval details, questions, or a plugin form's data)
  bb thread interactions approve <interaction-id> [id]
                                           Allow a command, file-change, plan, or tool-use approval
  bb thread interactions deny <interaction-id> [id]
                                           Deny an approval
  bb thread interactions grant <interaction-id> [id] --scope turn|session
                                           Grant a permission interaction
  bb thread interactions answer <interaction-id> [id] --choice <questionId=value> --text <questionId=text>
                                           Answer a provider's user question
  bb thread interactions respond <interaction-id> [id] --value '<json>'
                                           Answer a plugin form: a plugin's own request, or a request the agent raised through a provider (kind `<pluginId>/<name>`)
    --self                                 Target current thread (every subcommand)
    --json                                 Machine-readable output (every subcommand)

  `answer` may skip questions that `show` marks Optional.
  `show` prints a plugin form's `Data` so you can shape the `--value` JSON.
  A provider's plugin-defined request cannot be cancelled; stop the thread to
  back out of it.

Queued messages:

  bb thread queue list [<thread-id>] [--wait-holder plugin:<plugin-id>]
  bb thread queue create <thread-id> <message> [--file <path>] [--image <path>]
                         [--provider <id>] [--model <model>] [--permission-mode <mode>]
                         [--reasoning-level <level>] [--service-tier <tier>]
                         [--provider-switch-policy manual|recent-messages]
  bb thread queue update <thread-id> <message-id> [<message>] [--file <path>] [--image <path>]
                         [--send-at <when> | --clear-send-at] [--provider <id>] [--model <model>]
                         [--reasoning-level <level>] [--permission-mode <mode>]
                         [--service-tier <tier>]
                         [--provider-switch-policy manual|recent-messages]
                                           create and update also take --message-file <path>
  bb thread queue send <thread-id> <message-id> [--mode auto|steer]
  bb thread queue reorder <thread-id> <message-id> [--after <id>] [--before <id>]
  bb thread queue group <thread-id> <boundary-id> --prefix <comma-separated-ids>
  bb thread queue delete <thread-id> <message-id>

  create and update accept --client-mutation-id <id> together with
  --client-message-id <id>. Captured team update/delete also accept
  --expected-intent-id <id> with --expected-updated-at <timestamp>. The CLI
  captures the current team intent and row version before editing or deleting;
  provide the original pair explicitly to retry after that live row changed
  or disappeared. Update retries reuse both message identity flags. Delete
  retries reuse --client-mutation-id alone and the original intent/version.
  A stale retry cannot target a newer replacement in the same queue position.
  queue update --json may return kind: historical-team-mutation: this confirms
  the earlier acceptance and does not describe or recreate a live queue row.

  JSON queue rows expose targetKind (provider or team) and teamIntentId. A team
  row keeps its accepted destination even after the project binding changes.
  Editing an unadmitted team row cancels and replaces that intent atomically;
  an admitted row rejects edits. Deleting an unadmitted team row cancels it.
  Provider assignment controls apply only to provider rows.

  The `Sender` column identifies agent threads and system notices; user messages
  leave it blank. The SDK and `--json` include `initiator` and `senderThreadId`.
  `Provider` and `Model` show each task's assignment; an em dash marks a null
  provider, whose legacy or system-notice meaning is described below.
  `Switch policy` shows whether a task may transfer context and switch providers.
  SDK: `threads.queue.list` (all threads) and
  `threads.queuedMessages.list|create|send|update|delete` (one thread).

  New ordinary messages keep the provider that accepted them, as well as their
  model and execution options. SDK and JSON rows expose `providerId`; null means
  a legacy row whose provider was never recorded, or a core system notice that
  follows the chat's current provider. In the default manual mode, after switching the chat's provider, an
  assigned message stays queued with a failure instead of running on the other
  agent. Switch back before using `queue send`. Execution edits validate the
  assigned provider, including when a different agent is current. Text, timing,
  and deletion remain available.

  Use `queue create` or `queue update` with `--provider <id> --model <model>
  --permission-mode <mode>` to assign an ordinary task. SDK create/update take
  `providerId`. A different provider requires an explicit model and permissions;
  inherited execution input sources are not accepted. Assignment does not switch
  the chat or transmit context. In the queue editor, choose Assign task model,
  select parameters, then save the editor. Retry rows and core notices cannot
  be reassigned. Changing a provider clears its old failure without removing
  plugin holds or a scheduled send time.

  To pin a task while Codex is answering, use queue create with --provider codex
  --codex-account <ref> --model <model> --permission-mode <mode>. Use current for
  the CLI. This selects recent-messages and transfers up to 32768 UTF-8 bytes
  when a switch is necessary. SDK queuedMessages.create accepts codexQueue
  with hostId, environmentId, to and revision. Each pinned message runs on
  its confirmed account. A revoked target stops delivery.

  Before sending a new draft, choose Queue with model above the composer to
  select its provider, model, permissions and context policy, then Add to queue.
  Text and attachments are created with that assignment in one request through
  `threads.queuedMessages.create`, the same path as `queue create`; no temporary
  task is sent to the current provider first. The task may start immediately
  when idle, or wait behind the current turn. Manual policy does not switch
  the chat. Cancellation keeps the draft; a rejected create restores it,
  preserving edits made while the request was pending.

  Grouped rows must have matching provider assignments and source generations.
  A saved retry also requires its
  original native session; after a new session starts, cancel that retry and
  send a new request. Ordinary new tasks may run in a later session of their
  assigned provider. Failure recovery reads requests from the current session.
  `--provider-switch-policy recent-messages` explicitly allows an ordinary task
  to switch providers at execution. SDK create/update use `providerSwitchPolicy`;
  omitted create values default to `manual`, and reassignment without a new
  policy resets it to `manual`. In Assign task model, opt into automatic switching
  and save the editor. Changing providers clears that checkbox.
  A policy-only update preserves the execution tuple and does not require the
  assigned provider to be enabled or reachable. Dispatch validates it again.
  The server transfers recent visible text within a conservative 8192-token
  budget, further capped at one quarter of the target catalog window. Earlier
  messages may be omitted; hidden input, reasoning, tool results and attachment
  contents are excluded, and recognized credentials are redacted. Context is
  built when the task runs, after plugin admission and core waits. Active work
  is never steered to another provider. Retries, core notices and unassigned
  legacy rows cannot opt in. Grouped rows must share the policy and transition
  operation. The durable transition journal is reconciled before dispatch;
  failure retains the task, and claimed rows are consumed with the turn request.

  A queued message is one that could not dispatch yet. It is not in the
  timeline or `thread log` until it dispatches; thread list rows carry
  `queuedWork: none|waiting|failed`. Every one carries a typed reason in its
  `Waiting on` column (`waitingOn.kind` in JSON: `thread-busy`,
  `turn-starting`, `provisioning`, `host-offline`, `interaction`, `time` for
  `Send at`, `plugin` with `pluginId` and a reason, or `superseded` for a
  retry a newer message overtook, which is never sent automatically). `queue list` with no thread id lists every
  queued row in the workspace; `--wait-holder plugin:<plugin-id>` narrows it to
  the rows one plugin is holding.

  The `State` column (`state` in the SDK and `--json`) is one of `queued` (next
  behind the running turn), `scheduled` (goes at `Send at`), `waiting` (held by
  its typed reason), `failed_retrying` (an automatic retry is booked),
  `failed_exhausted` (retries spent; waits for you), or `claimed` (a dispatch
  attempt is sending it).

  Failed rows show their failure reason instead of their previous wait, followed
  by a recovery command: `bb thread queue send <thread-id> <message-id>`.
  Use it to retry immediately, including after automatic retries are exhausted.
  Editing the message does not clear its failure or trigger a retry; setting a
  new send time with `--send-at` does, and the row retries at that time.

  `queue update --send-at <when>` moves a row to a new send time, earlier or
  later, and `--clear-send-at` removes its send time so it goes as soon as
  nothing else holds it. Either works on any row not already sending, including
  a retry, and the message text is optional when you pass one. Changing only
  the time keeps an edit in progress in the app and does not touch the text. When
  the new time arrives the row is dispatched the same way as any scheduled send:
  `message.dispatch` hooks still apply, and a busy thread queues it again. The
  SDK takes `sendAt` (epoch ms, or null to clear) on
  `threads.queuedMessages.update`, with or without `input`; a time that has
  passed is rejected.

  `queue update --model`, `--reasoning-level`, `--permission-mode`, and
  `--service-tier` change what the row will run with; flags you leave out keep
  the row's current values, the same checks as a send apply (the machine's
  permission ceiling, the provider's levels), and the message text is optional.
  A row grouped with other rows is refused when its new options would no longer
  match theirs; ungroup it first. The SDK takes the same four fields on
  `threads.queuedMessages.update`.

  `queue create --depends-on <message-id>` waits for an assistant task in the
  same thread to succeed. Repeat the flag for up to 16 distinct predecessors.
  `queue update --depends-on` replaces the list without changing the text;
  `--clear-dependencies` removes it. The SDK uses `dependsOnQueuedMessageIds`
  on create/update and queue rows; omitted create values default to `[]`, while
  omitted update values keep the list. The app's task model form uses these
  same routes and preserves selected IDs after predecessors leave the queue.
  Cycles, self references, foreign threads and unavailable tasks are rejected.
  Retries, system notices and local `/clear` commands cannot be dependencies.
  Grouping requires identical dependencies; reordering does not bypass them.

  A predecessor leaving the queue means it was admitted, not completed. BB
  stores its actual accepted turn and terminal result separately, including
  across restarts and history pruning. Failed or cancelled predecessors keep
  dependents waiting; retry the original failed turn or edit the dependencies.
  Unrelated tasks behind a held task may proceed. The CLI lists dependency IDs;
  a dependency wait names the predecessor and its state. Send-now and steer
  preserve this condition, and context transfer happens only after it clears.

  `queue send` dispatches a row now, bypassing every plugin wait and its own
  schedule — the invariants (a running turn, an unfinished workspace, an
  unanswered interaction) still apply, and a message that hits one simply queues
  again. `--mode steer` uses those same send-now bypasses and re-attempts the row
  as a steer; it does not bypass the invariants, so a provisioning row remains
  queued until the workspace is ready.
  `queue delete` discards it instead. Both are always permitted.

  --compact-first runs the same /compact turn as `bb thread compact` and queues
  the message behind it, so it needs an idle or errored thread whose provider
  supports manual compaction; it cannot be combined with --send-at. The SDK
  takes `compactFirst: true` on `threads.send`, which also rejects
  `mode: "steer"`.

  --send-at takes an ISO 8601 timestamp (2026-08-25T09:00, local without an
  offset) or a duration from now (30s, 10m, 2h, 7d). A time that has already
  passed is rejected, as is a bare date, which has no time of day. Several
  queued rows on one thread are normal: two scheduled sends coexist. A
  scheduled spawn creates a `pending` thread and does no environment work (no
  worktree, no setup script) until it is due. The SDK takes `sendAt` in epoch
  milliseconds on `threads.spawn` and `threads.send`.

Application links in messages:

  Use an explicit Markdown link such as `[Review note](reflect://note/Project%20X)`
  or `[Open issue](linear://issue/ABC-123)`. The receiving user clicks the link
  to open it on their viewing device; sending or rendering a message never
  launches an application. Bare custom-scheme text is not auto-linked.

  BB asks before launching unless the user
  chose Always allow for that scheme on this BB site and device. Settings →
  General → Links → App links can revoke saved choices. Executable
  web schemes and reserved editor-action
  schemes remain blocked. Existing editor file links keep their file-opening
  behavior. Desktop and native mobile clients need application-link support
  (mobile bridge version 3); older clients show an update message. Web browsers
  handle their own OS handoff and cannot reliably report missing applications.
