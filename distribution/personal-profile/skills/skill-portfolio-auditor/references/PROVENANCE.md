# Provenance and review

Adapted from Sergey Kostenchuk's [Skill Portfolio Auditor](https://github.com/sergekostenchuk/skill-portfolio-auditor)
at commit `8db78d9a8bcf1db35b14fa69b0e6b4be566da588`.
Source documents inspected: `SKILL.md`, `LICENSE`, `scripts/analysis_pipeline.py`.
MIT copyright 2026 Skill Portfolio Auditor contributors; the original license is retained
in [../LICENSE](../LICENSE).

This adaptation rewrites the skill around BB's existing catalog. Its new TypeScript analyzer
is an independent implementation of read-only evidence and bounded lexical comparison.
No upstream Python scripts, provider adapters, workers, wiki synchronization, delta system,
third-party evaluator dependency or orchestrator is distributed or executed.

Static pre-adaptation scan: SkillSpector 2.13.8, `--no-llm`, selected staged SKILL.md/license,
LOW 8/100, recommendation SAFE. Rule EA2 MEDIUM matches the phrase "automatically modify"
inside a prohibition; manual review confirms that automatic runtime mutation is forbidden.
This is a contextual false positive, not evidence that the whole repository is safe.
The separately inspected analysis pipeline labels inference and has a 5000-pair bound.
Referenced upstream scripts/dependencies outside that inspected subset were not executed
or certified. Static checking is supplemented by manual source review; no model analysis,
provider switch or external MCP was used.

Adaptation limits: only catalog metadata, no full-content duplicate verdict, source hash,
semantic or behavioral equivalence claim. Live runtime installation was not performed.
