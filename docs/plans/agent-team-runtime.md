# Agent team runtime: M1 and M2a implementation

Status: the bounded M1 architecture gate and minimal M2a current-account source gate are verified. Foundation, common root launch, queue admission, durable scoped Stop, authenticated nested hierarchy/results, accepted role instructions, Codex adapter policy and durable origin-report delivery are implemented and tested internally. Explicit account snapshots now pass through server, daemon, runtime, Codex, SDK and CLI; see [M2a behavior and evidence](agent-team-account-binding.md). Ordinary chat-to-team entry, complete account management, full UI, live-provider conformance and sandbox/release gates remain separate. This is not a shipped team execution feature. The 41-function acceptance map is in agent-team-acceptance-map.md; the accepted ownership decision and bounded crash evidence are in agent-team-runtime-adr.md. Later sections preserve historical evidence for their named M1 slices.

## Ownership decision

The selected implementation is a core-owned team domain on the existing SQLite connection, thread lifecycle and queue. A second scheduler, provider runtime or workflow database has not been introduced. The direct spike and bounded crash matrix support this decision; see agent-team-runtime-adr.md for compared alternatives and exact proof limits.

## Durable origin delivery

Root raw reports produce one thread-scope system/operation event in the accepted origin dialog. The receipt and event commit together; notifications run after commit. Delivery does not enqueue a prompt, invoke the origin provider or accept a result. Exact task/request/input/execution generations and Stop/archive/project fences suppress stale delivery durably. A delivered event is historical and remains after later Stop; suppressed delivery does not replay when a fence changes.

Startup and periodic item sweeps recover a committed result without a receipt. Server-only terminal appends that lack a notification bus leave delivery pending for that sweep; native event reconciliation can deliver within its transaction and notify immediately after commit. Event pruning does not remove the receipt or permit a second event. The existing generic timeline distinguishes received delivery from a still-unverified report; M3 owns the richer chat result surface and public UI/SDK/CLI launch.

The latest evidence is under thread-storage/thr_7ajygdhekk/team-implementation/m1-origin-delivery: DB951, selected server365, timeline13, crash6, origin4 and child-handoff4. Focused sets overlap the broad totals. Crash restores use real SQLite and new server services; fake native providers do not spend live quotas. Full graph, account isolation and actual OS enforcement are not claimed.

The server owns configuration, accepted request snapshots, delegation policy, result acceptance and cancellation intent. The daemon owns processes, sessions and host-local execution. Provider plugins translate provider events. UI, SDK and CLI must call the same application service when the public feature is exposed.

## Hierarchy

A project message enters one configured orchestrator. That role can delegate to configured specialists, which may delegate further to explicitly permitted worker roles. A worker cannot instantiate the entry orchestrator as a child: returning a result and rework routes are separate operations.

Each task has one immutable request and parent task. Thread sidebar ownership is not task ownership: BB parentThreadId can change, while task history cannot. A root role uses its own prompt; a child inherits team and ancestor rules and adds its own prompt/rules. Ancestor system prompts do not replace the child's role. Native system instructions and AGENTS remain outside editable role text.

The definition supplies overall depth/task/concurrency limits and per-role delegation targets and child limits. The schema bounds delegation depth to three, but actual thread admission must also obey existing BB depth four relative to the origin's current ancestry. A deeply nested origin can therefore have less available depth.

Permissions may narrow down the tree; they cannot widen. The current backend permission modes are accept-edits, auto and full. A read-only label must not be silently mapped to accept-edits. A true read-only role requires a supported sandbox/tool capability enforced during execution.

## Native and managed descendants

M1 defines IDE-managed child tasks and BB threads. Codex-native subagents are observed provider activity inside one execution, not independently admitted TeamTasks. Their native references are namespaced by provider/session and are not BB thread IDs.

Codex already interrupts its known native tree when its execution is stopped. BB stop does not currently cascade through BB child threads. Team Stop must first commit cancellation generations for the selected task subtree, then settle runtime stop effects for exact executions. An unrelated sibling/request must remain live.

Strict managed execution must not silently enable native spawning outside team accounting. Before launch, the provider adapter must prove a per-session native-disabled policy or reject the workload. Native-managed mode requires a separate capability contract; it is not accepted by the current definition.

## Foundation now implemented

- Domain strict configuration with a single entry orchestrator, explicit limits, graph references, immutable parsed snapshots, delegation validation and application-instruction budget checks.
- Core tables for definitions, project default bindings, requests, hierarchical tasks and execution receipts.
- Revision compare-and-swap for definitions and project bindings. Deleted projects cannot acquire bindings.
- Transactional request acceptance, snapshot and root. Repeated identity returns the same accepted snapshot after config edits/restart; changed payload conflicts.
- Child reservation uses the accepted definition, parent/request generations, inherited permission ceiling, depth and lifetime task limits.
- Enqueue creates the task's queue payload and execution receipt together. It cannot adopt an arbitrary existing queue or another task's started/queued conversation. No separate task queue was added.
- Queue fingerprints permit an admission-time check against edits. Missing or corrupted fingerprints do not authorize dispatch.
- Execution receipts retain opaque thread/queue references after a child is purged; deletion cannot authorize another first execution.
- Cancellation records the selected subtree and returns its execution thread IDs. These IDs are not yet a substitute for acknowledged runtime Stop.

The single additive migration is 0175_tan_harry_osborn. Three intermediate unpublished migrations were removed with the official Drizzle drop command before regeneration; existing released migrations were untouched. Snapshots/journal were generated by Drizzle. NO ACTION on the request-to-definition FK preserves direct-delete protection while allowing a project's complete cascade.

## Required before M1 closes

1. Extend the tested atomic task/pending-child/queue binding to root, specialist and grandchild recovery. The internal managedTask creation option is not a public request field and does not itself authorize a production launch.
2. Complete account identity and caller authority checks before production exposure. Task/request generations, exact queue ownership, queue fingerprints, capacity and the strict Codex adapter policy now run through existing dispatch; these do not prove account selection or execution-scoped transport authority.
3. Keep the tested one-slot yield/resumption guarantee when connecting actual delegation tools. Capacity spans a team's requests and each parent's active children, excludes idle parents and retains stopping executions until the runtime releases them.
4. Extend the fake-provider root → specialist → grandchild evidence to authenticated tool calls and actual thread provisioning. The current hierarchy test seeds conversations and exercises real dispatch, persisted events and continuation queues; it is not a live provider run.
5. Preserve the tested cancellation liveness when connecting managed operation tools. A child cancelled before admission has no provider request/source receipt; its typed core cancellation observation resumes the parent without inventing one. Completed provider output remains separate and requires explicit verification.
6. Only then finalize the ownership ADR and expose the feature consistently through server, SDK, CLI and UI in subsequent milestones.

## Evidence

Focused domain contract checks: 47 passing cases; logs in thread-storage/thr_7ajygdhekk/team-implementation/m1-domain. The complete DB package subsequently passed all815 cases: m1-db-regression-all-r2.json. The earlier focused run covered25 team cases plus21 schema/journal/queue migration regressions: m1-db-tests-consolidated.json. Coverage includes rollback, snapshot replay, child/grandchild reservation, queue ownership/edit guards, receipt-aware replay after queue consumption, cancellation isolation, execution tombstones, populated upgrade and project purge. Domain and DB typechecks and type-aware lint passed. Upgrade fixtures use a shared dropAgentTeamTables helper when replaying pre-team migrations; the thread_run_dispatches fixture now targets its fixed migration timestamp rather than whichever migration happens to be last.

These checks prove the foundation, not live inference, full graph routing, native policy translation, public API/UI integration or installation. M1 remains in progress.

## Queue admission slice

The ordinary thread creation transaction has an internal beforeCommit callback. Managed creation uses it to insert the execution receipt and owned queue before the thread-created notification or any first dispatch. Snapshot/input mismatch or stale cancellation rolls the entire new thread and queue back. The managed creation path returns pending; it does not dispatch a second inline copy. The existing queue dispatcher performs the first admission and consumes the row atomically with pending-to-starting.

Dispatch identifies managed ownership by target thread as well as queue ID. Managed input must be the one exact owned queue row; inline sends, edited operations, mixed groups, retry input and context-clear operations cannot masquerade as independent work. The queue hash and generations are checked before awaits and again before committing dispatch. Warm sends also validate the final enriched input and effective execution tuple before command preparation. Input enrichment that changes the accepted payload currently fails closed; immutable attachment/mention materialization and supported role instruction injection are subsequent integration work.

Shared capacity is read in the existing immediate admission transaction, not in another scheduler. Starting, active and stopping executions count; idle parents do not. New snapshots cannot widen the concurrency limit promised to older active snapshots. A team-capacity core wait distinguishes team and parent limits. Send now cannot override it. The existing due sweep retries its recheckAt; app and CLI explain both scopes. This union is server API/DB/client state, not daemon wire, so no daemon protocol bump was needed. Updated clients are required to parse the new reason.

Editing a managed execution is rejected before the existing edit path can Stop or prepare rewind. This closes the side effect found during independent review. Other manual operation entry points still require the same early-boundary audit before public exposure; the dispatch guard alone is not a universal authorization boundary.

The ephemeral caller registry supplies random hashed, expiring, revocable execution credentials and revalidates generations on every resolution. Its focused checks cover expiry, rotation, restart and unavailable validation. It is not yet attached to the transport/proxy and does not close the documented caller provenance gap.

Admission evidence in thread-storage/thr_7ajygdhekk/team-implementation: m1-admission-db-all.json has821 passing DB cases; m1-admission-server-expanded.json has281 passing server cases across creation, queue dependencies, Stop/interleavings, recovery and existing operations. After the edit review fix, m1-edit-guard-final.json has65 passing cases and m1-edit-final-r2.json has9 passing managed admission cases with corrected command capture assertions. Ten package typecheck/type-aware tasks passed in m1-admission-final-checks.log; final server checks passed in m1-edit-final-checks-r2.log. Caller14, wait schema7, app28 and CLI2 focused cases passed. These suites overlap and must not be added as unique coverage.

Three existing dispatcher-paths assertions at lines209,237 and281 fail because buildTurnFailedEvent returns undefined. The same three failures were reproduced with HEAD f0bdb67 source overrides for every changed imported module; full-head-manifest.json, full-head-baseline-tests.json and full-head-baseline-test.log under m1-admission-review preserve the comparison. They remain open baseline failures and are not represented as a passing full server suite.

## Durable scoped Stop slice

Execution receipts now retain the first Stop intent, captured provider/session, settlement time and outcome. Cancellation targets come from the immutable task subtree and execution ledger, including completed tasks that still own a live runtime. Their accepted results remain intact. Repeated cancellation accepts only the current or original cancelled generation; an unrelated generation is rejected. Only owned, unadmitted queue input is cancelled and removed in the same transaction. Running queue receipts remain under existing lifecycle settlement.

The core service prepares existing thread Stop intents in that cancellation transaction and buffers notifications until commit. Runtime effects reuse the normal thread lifecycle and command path. A never-admitted pending thread can settle without contacting a provider. Active, retained and idle runtime targets require the captured source and a confirmed answer. A successful function return or local idle state is insufficient: timeout remains unconfirmed. Stop replies settle the team receipt in the same transaction as the existing reply handler; authoritative daemon reconciliation can confirm absence only without running work, pending commands, undelivered events or a changed source.

The existing item-sweep framework retries pending receipts at startup and periodically. Unconfirmed attempts enter its persisted backoff; excluded execution IDs are filtered before the bounded query limit so unavailable old targets do not starve later ones. This is an effect receipt in the current database, not another queue or provider scheduler. Missing or replacement sessions remain unavailable; they are never silently substituted.

Migration0176_fine_randall was generated from Drizzle schema and snapshots. Its generated copy statement incorrectly selected the five newly introduced columns from the old table; the SQL backfill was corrected to five NULL values. Generated snapshot/journal were not manually edited. A populated0175-to0176 upgrade, repeat migration, preserved identity/hash/input and foreign-key check passed; the second generation command found no schema changes.

Evidence: team-implementation/m1-stop-db-all.json has831 passing DB cases; m1-stop-server-final.json has99 passing server cases including the team service, ordinary Stop, public runtime Stop, queue interleavings and existing sweeps. Focused DB41 and server45 runs overlap these checks. Final server typecheck/type-aware lint/build passed in m1-stop-server-final-checks.log; DB typecheck/type-aware checks passed in m1-stop-final-checks.log. Independent review identified a fulfilled-but-unconfirmed recovery attempt that could starve the bounded list; receipt revalidation/backoff and a regression case close that finding. No live provider, login, reset or IDE installation was used.

At the scoped Stop revision, fake-runtime tests covered a specialist and grandchild while preserving their orchestrator and sibling. The later managed-input slice below adds hierarchy, explicit verdict and native-policy evidence; public chat-to-team integration and execution transport authority remain open.

## Managed inputs, results and continuation slice

Migration0177_fluffy_the_hunter adds owned managed inputs and task-result receipts. Its generated schema/snapshot/journal are unchanged by hand; an SQL data backfill preserves the exact initial execution identity, queue fingerprint, generations and timestamp for populated0176 databases. Each continuation owns a fresh existing queue row and fingerprint while retaining the original execution and conversation. The historical first queue ID is not treated as the only admissible input.

A running parent records an explicit, bounded set of direct children to await. Recording yield does not release a slot by itself: the existing provider lifecycle must settle the admitted turn and make the conversation idle. Once all required raw results exist, an idempotent yield key queues one continuation in the same parent conversation. Nested yield follows the same path; a worker does not recreate its orchestrator. Continuation membership preserves every result ID, with paginated inspection and a separately bounded16K inline excerpt. The32768 application-instruction budget remains independent of request/result input text.

Internal daemon-event settlement appends the batch and updates queue transport receipts before reconciling managed output in the same transaction. The result cites the exact actual request, turn, provider/session and final root agent-message event. A successful turn without that final message waits for later persisted output; nested or foreign-session messages cannot substitute for it. A bounded transport failure excerpt is compared with the exact persisted failure after shared normalization. Raw reports remain unverified until the owner or an admitted immediate-parent continuation records an explicit verdict and evidence.

A successful yielded turn intentionally creates no final task result. A failed or interrupted yielded turn creates an unverified terminal report for its ancestor and cannot become its own successful continuation. Stop generations fence late reports and continuations. The existing startup/periodic item sweep repairs persisted terminal-result gaps, with ready/excluded filters applied before its bounded limit. Ready-message lookup uses an indexed join rather than an events correlated subquery rejected by the repository's query-plan guard.

Strict managed Codex execution now requires the bundled adapter's native-subagent policy marker. Server start/submit force the policy regardless of ordinary provider preferences. The adapter checks supported Codex capabilities before start/resume/fork, emits agents.enabled=false and features.multi_agent_v2=false, and includes the policy in session identity. Unsupported adapters/old binaries fail closed. These changed session semantics require daemon protocol287. Ordinary conversations retain their preferences. This is adapter/contract test evidence, not proof of a live provider session or a sandbox security boundary.

Evidence under thread-storage/thr_7ajygdhekk/team-implementation: m1-managed-server-final.json has93 passing cases across managed hierarchy, policy, admission, caller, Stop, queue dependencies, dispatch recovery, send failures and internal tool events. The hierarchy cases include one-slot root/worker/grandchild dispatch, exact same-conversation return, duplicate terminal/continuation handling, Stop during yield and split-batch output with nested/foreign source rejection. Native-policy artifacts separately record Codex parameters45, session signature58 and contract54 passing cases. Server typecheck, type-aware lint and build passed in m1-managed-server-checks.log. Suites overlap and are not additive unique coverage.

Final DB verification: m1-managed-db/all-tests-final.json has848 passing cases. The focused58 cases overlap that run. Types/lint passed in types-lint-final-r2.log, and schema-drift.log reports no schema changes. The populated0176-to0177 upgrade, repeat migration and foreign-key check pass. Independent consumer review reproduced and then verified the oversized failure, delayed-final-output and failed-yield corrections; artifacts are in m1-native-policy/consumer-review.

The 41-function map distinguishes these internal guarantees from prototype behavior and shipped surfaces. Public chat-to-team entry, authenticated delegation/result tools, explicit account identity, read-only execution capability and SDK/CLI/UI parity remain subsequent gates. In particular, waiting on a never-admitted child cancelled by the owner still requires a typed cancellation-origin observation and parent wake; a provider result must not be invented for that path. No live login, inference, API spending, real limit reset or installation was used.

## Child cancellation observations and role instructions

Awaited children can now deliver a core cancellation observation without a fabricated provider request, turn or source. Migration `0178_small_lilandra` adds immutable cancellation facts and continuation cancellation membership. A reserved task or an execution whose complete owned history proves no admission can be delivered as `not-admitted`; this explicitly does not claim runtime Stop acknowledgement. Missing or admitted history requires the exact captured execution/generations/Stop timestamp to settle before it can release a waiting parent.

The same existing yield key queues one continuation in the original parent conversation. Cancellation does not revive a stopped parent or overwrite a raw report/verdict. Historical reports from the cancelled generation remain inspectable alongside the cancellation, whose meaning takes precedence. Partial Stop preserves siblings. The Stop service attempts ready continuation work after the cancellation transaction and again after confirmed runtime Stop. Continuation failure does not prevent Stop effects; the existing persisted result sweep repairs the committed cancellation gap. No additional scheduler was introduced.

The populated 0177-to-0178 migration copies existing input membership with an empty cancellation list and reconstructs only provable legacy child cancellations under a live request and ancestor chain. Ambiguous history cannot become a successful provider report. Upgrade fixtures preserve accepted verdicts, evidence and parent-verifier input foreign keys across the table rebuild, repeated migration and foreign-key validation.

Accepted role instructions are now included in both cold-start and resumed host commands. The role contributes its own prompt and inherits team/ancestor rules from the accepted snapshot, rather than mutable sidebar ancestry or later configuration edits. Global IDE and workspace AGENTS instructions remain present and the existing append mode is preserved. After asynchronous workspace/storage preparation, the runtime context rechecks Stop intent, generations and live ancestors; unavailable managed state cannot fall back to ordinary instructions.

The shell-facing machine proxy now denies the native tool callback path, including normalized and encoded aliases and WebSocket upgrades, even when configured or supplied Authorization contains the daemon Bearer. Public outer-auth forwarding and enrollment remain supported; the trusted daemon calls the upstream directly. The daemon protocol is now 288 so older hosts must update before this transport guarantee is used. This does not resolve ambient public CLI mutation authority or arbitrary same-UID shell access.

Evidence under `thread-storage/thr_7ajygdhekk/team-implementation`: `m1-cancellation-db/all-tests-final.json` has 860 passing DB cases; focused 70 overlap that run. `m1-cancellation-server-final.json` has 127 passing server cases, including six cancellation cases, on-disk SQLite backup/reopen recovery, role prompts, existing runtime configuration, queue, Stop and result regressions. Types, type-aware lint and server build passed in `m1-cancellation-server-checks-reviewed.log`. Proxy guard 20 and protocol contract 54 cases passed; their evidence is in `m1-execution-authority/proxy-guard` and `m1-callback-contract.json`. Official schema drift reports no changes. These checks use synthetic providers and isolated databases, without live login, inference, spending, resets or installation.

Recovery review found a first-page starvation case with 128 archived parents. Recovery now propagates unavailable own-yield failures into the existing persisted backoff, while late-event handling stays tolerant and a fresh child report can commit despite its unavailable parent. Two actual item-sweep cases verify that the next healthy wait is reached and raw audit is preserved (`m1-result-recovery/tests.json`).

M1 remains open for authenticated managed operation tools and their full thread-creation path, plus the separate ambient CLI mutation boundary. An internal server-derived caller now checks the exact admitted input/request, active root turn, provider/session/provider-thread, host/session and generation/Stop state. Its 38 focused DB cases, query-plan guard, types and lint passed in `m1-execution-authority/tool-callers`. No managed tool route is exposed yet; future mutations must resolve this caller again inside their transaction after any await and require the current daemon protocol. M2 account identity and later SDK/CLI/UI parity remain gates for the full 41-function goal.

## Authenticated managed operation slice

The internal daemon tool callback now dispatches reserved managed_delegate, managed_yield, managed_results and managed_verify names to one core application service before plugin lookup. Every operation resolves the exact currently admitted input from the authenticated daemon/session, host, persisted root turn, native conversation, provider source, execution and live task/request generations. Tool arguments cannot supply a parent task, verifier owner, source or execution identity. Incompatible daemon sessions fail closed. These internal operations are not a public team-launch API.

Runtime declarations and schemas live in a pure module to avoid importing thread creation back through runtime configuration. Only owned, live team executions receive managed tools. The delegate role enum and role names come from the accepted immutable snapshot, including when extra role prompts are empty; subsequent definition edits do not replace the allowed targets. Leaf roles receive no delegate tool. Plugin contributions cannot replace the reserved names. Existing global/workspace instructions and ordinary dialog tools remain on their established paths.

Delegation reserves a child under a key derived from the exact input and native call ID, then uses ordinary createThreadFromRequest with explicit accepted execution options and a pending managed queue. Its internal beforeCommit callback re-resolves the original input/request/turn/source after asynchronous preparation and checks the current environment. The same transaction rechecks sidebar hierarchy depth before binding the new thread, task and queue. Stop or excessive reparenting rolls the new execution back. Concurrent identical callbacks converge on one child execution; changed arguments conflict. The reservation remains durable if preparation is interrupted and can be replayed. A non-null role accountBindingId is explicitly rejected pending M2a; this slice does not promise selected-account execution.

Yield records direct child membership and requires the provider turn to end before freeing capacity. Results are available only in the current child-results continuation, default to one result/cancellation per page and permit at most ten, with independent membership-checked cursors. Verification always uses that exact managed input and cannot fall back to owner authority. Expected pure delegation/instruction policy denials become typed invalid-state tool failures rather than HTTP500; database and unexpected exception subclasses are not caught by that normalization.

Explicit Stop replay also repairs a legacy already-cancelled child that has no cancellation observation. Repair requires a live request/ancestor chain and either no execution or one exact previous-generation execution with captured Stop. It preserves the original task timestamp, generation and raw result, never rewrites an existing observation, and never treats generation-zero provider cancellation as business Stop. An admitted child still waits for the captured runtime acknowledgement before parent continuation. The before/after repro demonstrates zero observations and no continuation before repair, then one stable observation and a continuation after the exact acknowledgement; foreign-key checks remain clean. No schema or migration changed in this slice.

Evidence under thread-storage/thr_7ajygdhekk/team-implementation:

- m1-native-tools/server-regression.json: 193/193 cases across 20 server suites, covering all team suites plus ordinary thread creation/parent, queue dependencies, recovery, runtime configuration and internal callback regressions.
- m1-native-tools/server-checks.log: server typecheck, type-aware lint and build passed, three tasks. Turbo emitted sandbox cache I/O warnings; the checks themselves completed successfully.
- m1-tools-final.json: four endpoint scenarios, included in the193-case run. They cover concurrent identical delegation, a real pending child through native-shaped events, same-parent result/verification, forged identities, forbidden roles, source/protocol/Stop refusal and controlled Stop/reparent races during preparation.
- m1-delegation-policy/tests.json: 84/84 focused real-SQLite team cases, including the legacy replay repair and four typed policy-denial cases. types-lint.log passed. This is not a fresh run of the previously recorded full860-case DB package.
- m1-legacy-cancel/repro-summary.json and repro-fixed.log: the original missing-observation scenario now resumes its parent after a captured-source acknowledgement.

These suites overlap and must not be added as unique coverage. Independent scoped review closed the policy-error, undiscoverable-role and parent-depth findings. The endpoint fixture admits its root internally; recursive specialist-to-grandchild authenticated launch, ambient public CLI mutation authority, public UI/SDK/CLI launch parity and exact account binding remain separate gates. M1 and the full41-function AIDE-9 objective remain active. No live provider authentication, inference, API spending, real quota reset or IDE installation was performed.

## Common root launch and immutable origin placement

The internal startAgentTeamRequest service now accepts a root request and creates its pending owned execution through the same thread-creation service as managed delegation. The application service rejects a managed execution as a new root origin, requires a live ready origin on a compatible current host, uses the accepted entry role and structured request input, and keeps account binding unsupported until M2a. Every post-preparation commit revalidates the live task/request, original placement and hierarchy depth. Identical concurrent launches converge on one execution; Stop, archive and origin moves during preparation do not commit a new execution.

Migration0179_worthless_martin_li records immutable originEnvironmentId/originHostId on new accepted requests. Opaque IDs retain historical placement after environment/host deletion. A pair constraint prevents half-bound rows. Existing rows receive NULL/NULL rather than a guessed current origin. The official generated SQL copy was corrected to NULL for these new columns; snapshots and journal are tool-generated. Populated0178 upgrade preserves request hashes/snapshots, tasks, executions, inputs, raw results, verifier evidence, queue runs and queue rows; repeated migration and foreign-key checks pass.

Known placement is checked at queue admission and runtime/caller resolution, including after the first queue was consumed. Moving the original user dialog does not relocate an already bound execution. A legacy unbound request with unknown placement cannot start; a known execution receipt with legacy NULL placement can be read without dispatch wake. The current supported internal vertical uses one common pinned environment; per-role worktree policy remains future graph work.

The native directory-change tool is omitted for managed executions. Its handler also rejects managed ownership before any provision/attach effect and rechecks inside the attach transaction. Ordinary dialogs retain their established directory-change behavior.

Seven new launch scenarios prove common root creation, authenticated orchestrator→worker→reviewer under one shared slot, exact request/source/turn identity, same-parent result verification, concurrent replay, real SQLite backup/reopen, preparation races and both legacy paths. Cold fake-provider starts emit the actual thread/identity event. Reopen tests follow durable queued-task-run receipts rather than assuming a physical queue row remains after dispatch, and await the actual dispatcher before closing their connection.

Final evidence in thread-storage/thr_7ajygdhekk/team-implementation:

- m1-placement/all-tests.json: full DB package925/925 across75 files.
- m1-placement/focused-tests.json:177 focused/migration cases, overlapping the full DB run; DB types/lint and official generated schema drift passed.
- m1-root-launch/server-regression.json:344/344 selected server cases across23 files, including all team suites, ordinary creation/queue/recovery, directory changes and native callbacks.
- m1-root-launch/server-types-lint-final.log and server-build.log: server typecheck/type-aware lint/build passed. Turbo cache I/O warnings do not indicate check failure.
- m1-root-launch/launch-legacy.json:7/7 launch cases, included in344. The earlier179 environment-guard cases overlap the final server set.

Read-only scoped review found no new defect in launch, placement or directory refusal. The bounded M1 decision and explicit remaining crash-matrix cells are recorded in agent-team-runtime-adr.md. Execution-scoped CLI isolation remains an open production-exposure gate in agent-team-cli-authority.md. These reports do not prove live inference, selected account routing, complete graph policy, public chat→team or installed UI/SDK/CLI behavior. The full41-function objective remains in progress.
