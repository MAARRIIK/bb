---
name: design-feedback-collector
description: Capture and triage feedback on a specific screen or design artifact, preserve decisions and track verified application. Use when UI comments need owners, accepted or rejected decisions, status updates or a handoff in existing canvas comments or project notes.
---

# Design feedback collector

Keep feedback attached to the reviewed artifact and preserve disagreements. This skill
organizes decisions; use `design-critic` for visual analysis and `design-with-21st` for design.

1. Find the existing record. For canvas designs use `design_read` with resolved comments
   included and retain slug, artboard/file, element id and original comment id/number.
   For other artifacts use the project's existing review note/task/document. Do not create
   a parallel register, database, observer or mandatory routing hierarchy.
2. Preserve the original wording and source (user, agent, validation), then record target
   screen/artifact + revision, region/state, severity, owner, proposed action, decision,
   rationale, status and evidence in that same comment/note.
   Use [references/status-and-record.md](references/status-and-record.md).
3. Group related items only when target, intent and decision agree. Keep source ids and
   individual disagreements. A user preference is a decision input, not measured validation.
4. Persist accepted, partial, deferred and rejected decisions with reasons. Acceptance
   does not mean implemented. Do not infer consent for a new scope, paid tool or provider.
5. Apply only authorized changes. Mark `applied` only after inspecting the changed artifact
   and running the check appropriate to the claim. Record artifact path/revision, relevant
   state/viewport, check/result and evidence path. A planned test, file existence, source diff
   alone for a visual claim, or another agent's completion is insufficient.
6. For verified canvas fixes call `design_resolve_comments` with a note containing the
   decision, changed artifact and observed verification. Re-read with `includeResolved`.
   Treat tool errors/unknown ids as unresolved. Reopen if later evidence disproves the fix.
   Preserve rejected/deferred rationale in the original comment or existing project note;
   never use the applied-resolution tool to imply a rejected item was implemented.
7. Report accepted work still open, verified applied items and remaining unknowns.

Do not store secrets, private access URLs, credentials or unnecessary personal data in
feedback. Do not upload screenshots externally by default. If persistence tools are
unavailable, return a pending note update and mark it unsaved; do not claim persistence.
See [references/PROVENANCE.md](references/PROVENANCE.md).
