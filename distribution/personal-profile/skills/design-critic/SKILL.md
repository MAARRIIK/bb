---
name: design-critic
description: Review an existing screen, screenshot, Figma frame or rendered artifact for observable composition, hierarchy, typography, contrast and interaction-state issues. Use for a visual critique or actionable fix brief after a design exists.
---

# Design critic

Complement the primary `design-with-21st` workflow. Do not replace its reference/component
selection or turn a critique into a full redesign without the user's request.

1. Identify the screen/artifact, revision or path, viewport, intended user task and evidence:
   screenshot, Figma context, rendered browser, source, or Manual. Use supplied/local evidence
   first; do not upload private screenshots or use paid/cloud analysis without authorization.
2. Inspect the artifact. If only source is available, label visual conclusions as hypotheses;
   if no artifact can be inspected, give a review plan and mark findings unverified.
3. Apply [references/criteria.md](references/criteria.md). For each finding cite the region,
   observed fact, consequence for the user's task, severity and a concrete correction.
   Separate observations from inferences. Avoid unsupported taste scores or generic claims
   such as "modern", "boring" or "needs pop".
4. Prioritize a small fix brief by impact. Preserve the accepted direction and identify
   what evidence would verify each fix. Missing states are unknown, not passing.
5. Feed accepted findings to `design-feedback-collector` in existing canvas comments or
   project notes. Critique alone does not authorize implementation or prove a fix applied.
6. After authorized changes, inspect the changed artifact at the relevant viewport/state;
   report actual checks and unresolved evidence gaps.

A screenshot cannot prove DOM semantics, keyboard behavior, measured contrast, performance
or accessibility compliance. For contrast, label a visual risk unless actual foreground,
background and ratio were measured; record how and on which state. Do not invent evidence.
No mandatory external services, orchestrator, new provider or second review database.
See [references/PROVENANCE.md](references/PROVENANCE.md).
