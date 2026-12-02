---
name: egm
description: "Optional Elephant-Goldfish design and plan review. Choose at AI discretion for consequential architecture, risky migrations, ambiguous specifications, or explicit EGM requests; skip routine fixes, styling, factual answers, and already adequate checks."
license: Apache-2.0
---

# Optional Elephant-Goldfish for BB IDE

Use this capability at your discretion within the user's authorized task. It is
not a mandatory workflow, automatic end-of-turn check, or replacement Advisor.
Do not invoke it merely because code changed. State briefly why an independent
review will help before starting one. Installation alone starts no reviewers.

Read [BB integration](references/bb-integration.md) only when using EGM. That
file selects a bounded review or routes an explicitly requested full workflow.
Keep the complete upstream runtime under `runtime/`; load only the persona,
standard, or workflow needed for the current task. Do not load all eight
workflows or all reviewers into the main context.

For this BB entrypoint, user instructions and the integration policy take
precedence over upstream defaults about English, repeated approvals, review
stage count, and model choice. Normal host permission boundaries still apply.
