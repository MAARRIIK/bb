---
name: skill-portfolio-cli
description: Command and SDK reference for the skill-portfolio audit plugin. Read when invoking its deterministic read-only catalog audit or interpreting coverage and candidates.
---

# Skill portfolio command

`bb skill-portfolio audit <project-id> [--environment <environment-id>] [--max-pairs <0..20000>]`

Always returns JSON. Defaults: project catalog, 5000 pairs. Zero pairs inventories only.
No paths, scripts, secrets, skill contents or arbitrary trees are read by this plugin.
It calls the existing SDK skill catalog. At most 1000 entries are accepted; invalid or
oversized catalogs fail. The first 200 candidate pairs are returned; matched pair counts
and explicit output truncation remain available.

SDK callers use `sdk.plugins.callRpc` on plugin id `bb--skill-portfolio-audit`, method `audit`,
with `{ projectId, environmentId: null, maxPairs: 5000 }` and the exported
`auditReportSchema` from `audit.ts` (or discover the published RPC output schema).

Review the inventory paths and metadata hashes, each candidate's shared tokens and reasons,
and all coverage fields. Heuristics detect repeated names/descriptions and lexical overlap;
they do not prove duplication or authorize merging. Full pair coverage applies only to
metadata in the returned catalog. A capped prefix has order bias. Report missing sources,
uninspected bodies and output truncation when presenting results.

This reference complements the profile's `skill-portfolio-auditor` skill and does not
automatically attach an auditor or start work.
