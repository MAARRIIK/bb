# Agent team runtime ownership

Current role-workspace policy is specified in [M4.08 frozen role workspaces](agent-team-graph-execution.md). It extends the historical shared-origin vertical below through existing core admission; public graph and installed acceptance remain separate gates.

Status: accepted core-owned selection. The bounded M1 architecture gate is verified by the internal crash/Stop matrix and durable origin-delivery evidence below. This ADR does not approve production exposure or close the remaining AIDE-9 milestones.

## Decision

Keep accepted definitions, request/task lineage, managed inputs, execution receipts, raw results and verdicts in the existing core SQLite connection. Reuse the current thread creation, queue admission, daemon event settlement, Stop and recovery services. No second scheduler or workflow database is introduced.

| Candidate | Assessment | Decision |
|---|---|---|
| Core-owned team domain with existing lifecycle/queue | Acceptance/root and managed thread/queue binding use immediate core transactions. Real SQLite and fake-provider endpoint tests exercise existing admission, one-slot yield, nested continuation, Stop, recovery and replay. | Selected for implementation. The bounded crash matrix below supports this ownership decision. |
| Team adapter on the workflow service | The plugin has a separate SQLite store. It would require outbox/inbox and cross-store reconciliation for the same core-owned thread effects. No missing workflow-only primitive has been demonstrated by the current spike. | Do not add this second commit boundary without evidence of a concrete missing guarantee. |
| New shared dispatch primitive | Existing thread creation, queue ownership, Stop and terminal reconciliation already supply the required extension points. Both team and ordinary paths use those services. | No generic engine extraction justified by current evidence. |

The server owns product policy, immutable accepted snapshots and result acceptance. The daemon owns host-local runtime and process state. Provider adapters translate provider events. Public UI, SDK and CLI must use the same application services when exposed.

## Current proof

- The common internal startAgentTeamRequest service accepts one root and creates its pending execution through createThreadFromRequest. Concurrent identical requests converge on one task, thread, queue and execution receipt.
- A real native-shaped endpoint chain creates orchestrator, worker and reviewer without seeding managed executions. Parents yield and release capacity after their turn ends; results resume the same parent thread and require explicit verification.
- Acceptance records immutable origin environment/host IDs. Queue and runtime checks reject a changed execution placement. A failed preparation cannot later adopt another origin host. Managed directory changes are rejected before provisioning and again in the attach transaction.
- On-disk backup/reopen preserves the root receipt and actual queued-task run. A repeated launch does not create another execution. Physical queue-row absence after admission is not treated as missing ownership.
- Migration0179 leaves historical placement unknown, preserves hashes/snapshots/execution/input/result/verifier evidence and passes repeated migration and foreign-key checks. An unbound unknown legacy request cannot launch; an existing legacy receipt returns without waking execution.
- Root result delivery uses the existing thread-scope system/operation event and a receipt in the same core SQLite transaction. Raw result, verdict and task status remain separate; receiving a report is not verification. The existing timeline marks delivery finished with an explicit awaiting-verification title. No origin prompt, inference or second scheduler is created.
- Migration0180 is additive. Its receipt remains after event pruning, fences late/stale/cancelled or unavailable origins, and is recovered by the existing startup/periodic item-sweep framework. New SQLite worker connections exercise genuine concurrent delivery and rollback; a populated0179 database upgrades twice without invented delivery or changed verifier evidence.
- The full DB package passed951 cases. Selected server regression passed365 cases across26 files, including all team suites and periodic sweeps; focused timeline projection passed13 cases. Server/domain/thread-view and DB typechecks/type-aware lint, server build and generated schema drift passed. Reports are under thread-storage/thr_7ajygdhekk/team-implementation/m1-origin-delivery. Focused runs overlap these totals; this is not a full-server-suite claim.

## Original bounded crash matrix

| Boundary | Authoritative evidence now | Scope |
|---|---|---|
| Acceptance before enqueue | agent-team-crash-boundaries.test.ts saves acceptance without an execution, closes the source server/database, creates fresh server services from SQLite and provisions the same root once. Stop before provisioning prevents any execution. | Internal common launcher, real SQLite and fake provider. |
| Queue claim before provider acknowledgement | The crash suite loses the RPC reply and restores twice. Exact dispatch/input/execution/request receipts remain; uncertain work is not inferred again. Stop followed by late terminal output cannot publish a result. | Server crash with a surviving daemon using the same instanceId. A different daemon instance legitimately interrupts transport; it is not silently treated as surviving work. |
| Provider acknowledgement before native identity | The crash suite restores after accepted RPC but before turn binding; late native-shaped identity/input events bind the original request once. Replayed events do not enqueue inference; Stop fences late terminal output. | Fresh hub, provider registry, lifecycle dedupers and pending interactions. |
| Terminal result before handoff | agent-team-result-recovery.test.ts restores a fresh server after a committed child raw report but before continuation. Two sweeps enqueue one continuation in the same parent with the same result IDs; Stop prevents handoff. | Controlled transaction cut point, no reused old server services. |
| Handoff before origin notification | agent-team-origin-delivery.test.ts restores after a committed root report, delivers one origin event/receipt, then restores again after delivery. Notification is observed only outside a DB transaction; no origin queue or inference appears. | Event+receipt is authoritative; a lost live notification cannot duplicate delivery. Reconnecting clients reread durable history. |
| Stop around commits | The crash cases pair each boundary with Stop. Origin tests cover Stop before recovery and after committed delivery: late delivery is suppressed, while an already committed event remains historical and creates no new work. | Complements existing captured runtime acknowledgement, subtree cancellation, timeout/backoff and preparation-race suites. |

The original bounded ownership decision is closed by these proofs. They do not prove full graph/rework behavior, real provider inference, multi-account isolation or production OS sandboxing. Those remain explicit later gates rather than reasons to build another runtime.

## Later gates

At this ADR evidence point, M2a still had to pin the selected account/effective route and managed launch rejected non-null accountBindingId. This historical limitation is superseded by the verified [M2a source gate](agent-team-account-binding.md). M3 ordinary chat entry remains WIP, with its current limits in [agent-team-chat-entry.md](agent-team-chat-entry.md).

M3 owns public chat entry, common UI/SDK/CLI launch and user-dialog result presentation. M4 owns complete graph routing, rework, joins and per-role workspace policy. The present internal vertical supports a shared pinned environment; separate role worktrees are not advertised.

Strict execution authority and enforced read-only permissions are production-exposure gates. Native callback provenance is implemented, while the ambient CLI/same-UID boundary remains open as described in agent-team-cli-authority.md. Tokens or proxy headers alone are not OS isolation.

The complete41-function AIDE-9 objective remains unchanged. No live login, inference, API spending, quota reset or working-IDE installation was used.
