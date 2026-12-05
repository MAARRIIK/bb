# Provenance and review

Adapted from Sergey Kostenchuk's [UI/UX Agent Skill System](https://github.com/sergekostenchuk/ui-ux-agent-skill-system)
at commit `ddaedd712a37d7523f0ce99f556abe68ded7a315`, specifically
`core/skills/design-feedback-collector/`. Local name: `design-feedback-collector`.
Copyright 2026 Sergey Kostenchuk. Apache-2.0; original [../LICENSE](../LICENSE)
and [../NOTICE](../NOTICE) are retained.

The selected source SKILL.md, its references, template/schema, eval definitions and agent
metadata were inspected as untrusted text. Pre-adaptation SkillSpector 2.13.8 static scan
of that selected staged directory with `--no-llm`: LOW 0/100, SAFE, no findings.
This covers only those documents, not the full UI system or executable dependencies.
No downloaded code or validation commands were executed.

This adaptation rewrites the workflow for BB and narrows its triggers. It removes shared
relative policy/validator dependencies, implicit orchestrator routing, council/review-board
requirements, dashboard conventions and default external services. It preserves observable
criteria and evidence/decision separation, uses existing canvas comments/project notes,
and requires inspection of the changed artifact before applied status. No system-wide UI
router, UI UX Pro Max, new database or background observer is included.

Manual review found no credential access, hidden exfiltration or persistence in the selected
documents. Risk scores are static signals; they do not prove future skill behavior.
