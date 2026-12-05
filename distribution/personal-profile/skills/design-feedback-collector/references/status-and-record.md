# Decisions in existing records

| Semantic status | Required evidence |
| --- | --- |
| open | Target artifact and original feedback/source |
| accepted | Decision and rationale; work still pending |
| partially_accepted | Accepted portion and rejected/deferred portion with reasons |
| partially_applied | Verified changed portion plus explicit remaining work |
| deferred | Reason and condition for revisiting |
| rejected | Explicit owner decision and reason; no applied claim |
| applied | Accepted action, changed artifact/revision and completed verification |
| reopened | New contrary evidence or regression, next action |

Canvas has its own lifecycle (`pending`, `sent`, `resolved`), not this richer status enum.
Keep that lifecycle intact. Preserve original comment text and append the semantic
decision/status to its body through the existing canvas comment editing surface
(`update_comment` RPC/UI) or link the existing project note. Do not introduce a new schema.
Only a verified implemented fix uses `design_resolve_comments`; it stores its note in
`resolution`. Read it back using `design_read({ slug, includeResolved: true })`.
A canvas `resolved` flag by itself is not evidence that a visual fix is applied.

Use the current comment/notes API if available. Discover its input schema before a direct
SDK RPC call; do not guess workspace ids or rewrite the entire comments file. If editing
is unavailable, update an existing project note with the original comment id and link it
in the handoff. If neither write surface is available, report an unsaved decision.

Append this block to the existing record, retaining its original body and id:

```text
Target: screen / artifact path or id / revision / viewport / state / region
Source: user | agent | validation; original comment id
Owner:
Severity: low | medium | high | critical
Status:
Decision + rationale:
Accepted portion / remaining portion:
Action:
Verification: Planned | Skipped | Manual | Ran; exact check and observed result
Changed artifact + revision:
Evidence path:
Next action:
```

Example: "accepted: increase label contrast; settings/default, comment #3; owner: design".
This remains open until the edited settings artifact is inspected. After inspecting,
record actual colors/ratio if the claim is measured contrast, or label it a manual visual
check. Resolve only the verified portion; keep remaining keyboard/state checks open.

A rejected preference may be closed administratively in the existing UI with its rejection
reason, but its semantic status remains rejected. Never relabel it applied.
