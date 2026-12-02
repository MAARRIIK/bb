# BB integration policy

## Choosing whether to run

Use a Goldfish when a concrete unresolved design risk warrants independent
scrutiny: a consequential architecture decision, migration, multi-component
contract, or specification that can hide assumptions. Skip it for small edits,
UI polish, simple explanations, installations, and changes whose relevant
checks already resolve the uncertainty. The user can explicitly request or
forbid EGM. No MCP, hook, daemon, schedule, or separate EGM account is needed.

The default is one bounded review, not the upstream interactive state machine.
Apply the relevant upstream persona and standard without importing the full
multi-stage orchestration. Do not create a checklist or ask for approval just
to enable a review already covered by the user's task and discretion policy.

## Default bounded review

1. Identify the exact artifact and unresolved question. Reuse an existing plan
   or design. If needed, write a concise task-local design note; do not generate
   a suite of documents for a small change. Put temporary notes/reports in the
   host's thread storage where available. Do not overwrite an existing report.
2. Select one persona and the matching standard, relative to `../runtime/`
   from this policy file:
   - Architecture and design trade-offs: `agents/design_critic.md` with
     `resources/document_standards/feature-spec-standard.md`.
   - Actionability and migration details: `agents/implementation_readiness.md`
     with `resources/document_standards/implementation-readiness-standard.md`.
   - Document self-sufficiency: `agents/comprehension.md`; provide the document
     alone, without code or a contextual reading list.
   Add a second reviewer only for a separate, stated risk. Do not automatically
   run all five stages, a synthesizer, or an iterative review loop.
3. Resolve absolute paths and verify the selected files exist. The plugin root
   is the `runtime/` directory next to the entrypoint SKILL.md, not the project
   root or the current working directory. Do not execute plugin installation
   commands from bundled documentation to use these files.
4. Use the host's native fresh-context subagent API. For Codex tools exposing
   `fork_turns`, set `fork_turns: "none"`; if the schema instead exposes
   `fork_context`, set it to false. Never inherit the parent transcript.
   For Claude or Antigravity, use the actual native isolation mechanism exposed
   by that host; do not invent APIs or shell out to a second CLI as a fallback.
5. In Codex, follow the user's model policy: the coordinator and complex design
   reviewers use `gpt-6.1-sol` with reasoning `high`; repetitive medium work uses
   `gpt-6.1-terra` with `medium`; documentation and routine work use
   `gpt-6-luna`. Do not silently substitute an unavailable model. Outside Codex,
   keep the configured provider and its model policy.
6. Pass the reviewer its absolute persona, selected standard if applicable,
   target document, explicit reading list, and narrow review question. Include
   these boundary rules: read-only; no edits, commands with side effects, nested
   delegation, conversation-history lookup, or memory retrieval to reconstruct
   missing context. Read the required files before reporting findings. Return
   severity, evidence/file locations, and practical correction suggestions.
7. Wait for actual completion. A failed or timed-out reviewer is not a clean
   review. Report inaccessible inputs or missing isolation; never simulate an
   independent review in the parent context. Fresh conversation context does
   not prove isolation from host-level instruction files or shared filesystem.
8. The coordinator assesses findings against the actual code and task. Correct
   relevant issues within existing authorization, verify the correction, and
   continue the task. Do not automatically re-run EGM; another pass needs a
   remaining material concern. Summarize the result and link the report.

## Language, scope, and consent

Use Russian for user-facing text unless asked otherwise. Preserve source code,
commands, quotations, and filenames. User and repository instructions win over
upstream presentation rules. Existing authorization covers routine reversible
work; do not add EGM-specific confirmation gates or refuse a delegated routine
choice just because an upstream template asks for one. Missing consequential
user decisions and the host's actual permission requirements still apply.
A review does not itself authorize a deploy, merge, external message, release,
or unrelated implementation. EGM is advisory, not a permission broker.

## Explicit full EGM workflows

Only when a full process or a named workflow is requested, read the matching
file under `runtime/skills/` relative to the entrypoint directory:

- `egm-brainstorm/SKILL.md`: shape requirements and options.
- `egm-draft/SKILL.md`: draft a substantial design document.
- `egm-review/SKILL.md`: staged software-design review.
- `egm-review-loop/SKILL.md`: repeated reviewers with named standards.
- `egm-lite/SKILL.md`: the upstream interactive checklist/implementation flow.
- `egm-resolve/SKILL.md`: triage review findings.
- `egm-bootstrap/SKILL.md`: document an existing codebase.
- `egm-drift-report/SKILL.md`: compare documentation against code.

Their original `disable-model-invocation` settings remain intact; the BB `egm`
entrypoint supplies the AI-discretion integration. Keep `agents/`, `resources/`,
and `docs/` relative to the runtime plugin root. Do not flatten their layout.
For Codex review execution, additionally read `runtime/docs/codex.md`; for
Claude use `runtime/docs/claude.md`; for other hosts use
`runtime/docs/harnesses.md`. Loading a full workflow does not override the BB
language, authorization, isolation, or model policy. Select only the requested
stages; do not treat a full multi-round process as the default.
