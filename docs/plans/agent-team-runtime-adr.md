# Agent team runtime ownership

Status: provisional core-owned selection. The original bounded M1 gate remains open until the complete crash matrix and origin-delivery proof are recorded. This ADR does not approve production exposure.

## Decision

Keep accepted definitions, request/task lineage, managed inputs, execution receipts, raw results and verdicts in the existing core SQLite connection. Reuse the current thread creation, queue admission, daemon event settlement, Stop and recovery services. No second scheduler or workflow database is introduced.

| Candidate | Assessment | Decision |
|---|---|---|
| Core-owned team domain with existing lifecycle/queue | Acceptance/root and managed thread/queue binding use immediate core transactions. Real SQLite and fake-provider endpoint tests exercise existing admission, one-slot yield, nested continuation, Stop, recovery and replay. | Provisional selection, subject to the remaining crash cells below. |
| Team adapter on the workflow service | The plugin has a separate SQLite store. It would require outbox/inbox and cross-store reconciliation for the same core-owned thread effects. No missing workflow-only primitive has been demonstrated by the current spike. | Do not add this second commit boundary without evidence of a concrete missing guarantee. |
| New shared dispatch primitive | Existing thread creation, queue ownership, Stop and terminal reconciliation already supply the required extension points. Both team and ordinary paths use those services. | No generic engine extraction justified by current evidence. |

The server owns product policy, immutable accepted snapshots and result acceptance. The daemon owns host-local runtime and process state. Provider adapters translate provider events. Public UI, SDK and CLI must use the same application services when exposed.

## Current proof

- The common internal startAgentTeamRequest service accepts one root and creates its pending execution through createThreadFromRequest. Concurrent identical requests converge on one task, thread, queue and execution receipt.
- A real native-shaped endpoint chain creates orchestrator, worker and reviewer without seeding managed executions. Parents yield and release capacity after their turn ends; results resume the same parent thread and require explicit verification.
- Acceptance records immutable origin environment/host IDs. Queue and runtime checks reject a changed execution placement. A failed preparation cannot later adopt another origin host. Managed directory changes are rejected before provisioning and again in the attach transaction.
- On-disk backup/reopen preserves the root receipt and actual queued-task run. A repeated launch does not create another execution. Physical queue-row absence after admission is not treated as missing ownership.
- Migration0179 leaves historical placement unknown, preserves hashes/snapshots/execution/input/result/verifier evidence and passes repeated migration and foreign-key checks. An unbound unknown legacy request cannot launch; an existing legacy receipt returns without waking execution.
- The full DB package passed925 cases. Selected server regression passed344 cases across23 files. Server and DB typechecks/type-aware lint, server build and generated schema drift passed. Reports are under thread-storage/thr_7ajygdhekk/team-implementation/m1-placement and m1-root-launch. Focused runs overlap these totals.

## Original bounded crash matrix

| Boundary | Authoritative evidence now | Remaining proof |
|---|---|---|
| Acceptance before enqueue | Accepted snapshot and root survive failed preparation; Stop/archive/environment races create no execution. Known origin drift rejects the same-key retry. | Inject and reopen after acceptance before successful root provisioning, then reconcile the same identity. |
| Queue claim before provider acknowledgement | Existing admission, queued-task-run and dispatch recovery suites are included in regression. | Record the exact team-specific uncertain-acceptance case and assert no blind second inference. |
| Provider acknowledgement before native identity | Existing source/turn/input guards and native-shaped identity lifecycle are tested. | Record an explicit restart at this boundary, with the original command and acknowledgement receipts. |
| Terminal result before handoff | Managed raw result persistence and continuation/recovery suites retain exact source and current input membership. | Add a full process-style restore at the selected cut point, beyond a single SQLite connection replay. |
| Handoff before origin notification | Same-parent result delivery and explicit verification are tested. | Durable delivery to the original user dialog is not implemented by the internal root launcher; prove delivery identity and deduplication before claiming this cell. |
| Stop around commits | Subtree Stop, captured runtime acknowledgement, cancellation observations and controlled preparation races are tested. | Run Stop against each remaining cut point above and retain the receipts. |

A test name or general queue regression is not substituted for an untested cut point. The open cells keep M1 in progress; they are not reasons to build another runtime.

## Later gates

M2a must pin the selected account and effective route across model lookup, admission, resume and restart. Current managed launch rejects non-null accountBindingId and is not an account-binding implementation.

M3 owns public chat entry, common UI/SDK/CLI launch and user-dialog result presentation. M4 owns complete graph routing, rework, joins and per-role workspace policy. The present internal vertical supports a shared pinned environment; separate role worktrees are not advertised.

Strict execution authority and enforced read-only permissions are production-exposure gates. Native callback provenance is implemented, while the ambient CLI/same-UID boundary remains open as described in agent-team-cli-authority.md. Tokens or proxy headers alone are not OS isolation.

The complete41-function AIDE-9 objective remains unchanged. No live login, inference, API spending, quota reset or working-IDE installation was used.

