# Audit contract

CLI: `bb skill-portfolio audit <project-id> [--environment <environment-id>] [--max-pairs <0..20000>]`.
The command always prints JSON. Default budget: 5000 pairs. Maximum inventory: 1000 entries;
oversized or malformed input is rejected rather than silently trimmed. Maximum returned
candidates: 200. All budgeted pairs are still counted when that output cap is reached.

SDK: call `sdk.plugins.callRpc({ pluginId: "bb--skill-portfolio-audit", method: "audit",
input: { projectId, environmentId: null, maxPairs: 5000 }, outputSchema: auditReportSchema })`.
Import `auditReportSchema` from the plugin's `audit.ts` in a local integration, or consume
the published RPC schema through existing plugin discovery. No new SDK core member is needed.

Inventory comes from `sdk.skills.list({ projectId, environmentId })`. It includes exactly
the catalog response, not every provider's on-disk skill. Disabled, shadowed, colliding,
unavailable and provider-only skills can be missing. The plugin does not read SKILL.md bodies,
scripts, references or arbitrary paths.

Pairs are visited in source-path/id order. Same normalized names, identical nonempty
descriptions, or at least three shared meaningful words with Jaccard >= 0.5 produce candidates.
Normalization uses NFKC, lowercase and whitespace folding; tokenization uses Unicode letters
and numbers with a small English/Russian stopword set. This does not understand semantic
equivalence, translation, negation, specialization or runtime behavior.

Each entry contains a SHA-256 of selected catalog metadata. The snapshot hashes the sorted
inventory. Provider lists are sorted and deduplicated. Hashes are reproducibility evidence
for the metadata only; they are not file integrity claims.

Report `coverage.exhaustive` separately from `coverage.candidatesTruncated`. Exhaustive
means all pairs of this catalog snapshot were evaluated by this heuristic, not all skill
content or all runtime sources. Incomplete prefix coverage is biased by order; do not make
portfolio-wide claims from it. The report's `limitations` must accompany recommendations.
