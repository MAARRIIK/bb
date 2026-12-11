# bb-plugin-memory

BB's official plugin for durable, progressively disclosed agent memory. It
provides:

Because this memory store works across providers, we recommend turning off
provider-native memory while using it: the Claude Code memory and Codex memory
switches under Settings → Plugins → Claude Code provider and Codex provider.
That avoids duplicated or conflicting memories split between Codex, Claude
Code, and bb.

- plugin-private SQLite storage with append-only migrations;
- global and current-project memory scopes;
- an automatically injected, 3,900-character summary catalog through
  `bb.agents.contributeInstructions`;
- CLI-only agent access through `bb memory` (no native agent tools);
- FTS5 search followed by full-record reads;
- explicit provenance, tags, kinds, importance, pinning, and version history;
- optimistic update/forget operations and soft deletion;
- basic prompt-injection and secret-pattern rejection;
- a bundled `memory` skill that teaches agents retrieval and write policy.
- a Settings → Memory table for reviewing, editing, and deleting every stored
  global or project memory.

## Install

Install Memory from the BB Official catalog:

```bash
bb plugin install memory
bb plugin list
```

## Try it

```bash
bb memory add \
  --scope project \
  --name turbo-validation \
  --summary "Use Turbo for builds and typechecks" \
  --details "Run pnpm exec turbo run typecheck --filter=@bb/<pkg>." \
  --kind procedure \
  --tag build \
  --tag testing \
  --importance 80 \
  --reason "Durable repository validation convention" \
  --json

bb memory search "Turbo typecheck" --scope all --json
bb memory get <id> --scope all --json
```

Project writes take the invoking CLI's BB project context. Global writes must
explicitly pass `--scope global`. The injected catalog refreshes at every
thread start / turn submission, so a successful CLI write is visible on the
next turn.

## Limitations

- CLI calls require loopback access to the local server. Claude's macOS
  workspace sandbox permits this; Linux and other provider sandboxes may
  still block it.
- Retrieval is FTS5 keyword search in this first version; embeddings and
  background reflection are deliberately deferred.
- The safety scanner is a guardrail, not a substitute for avoiding sensitive
  memory content.

## Develop

```bash
pnpm exec turbo run test typecheck --filter=bb-plugin-memory
bb plugin dev ./plugins/memory
```

## Team memory

The team's Memory tab reads and explicitly edits one project-scoped record in
this same store. It checks the current team/project through the core SDK before
reading or writing. Both the record id and version must match; stale edits
remain in the editor until the user reloads the saved version. Clearing the
text soft-deletes the entry and preserves history. This does not edit team
rules, role instructions, account profiles, or global memory.

The frontend SDK calls `plugins.callRpc` on plugin `memory` with methods
`experimental_teamMemoryGet` and `experimental_teamMemorySave`. Their shared
schemas are in `team-context.ts`. CLI commands call the same handlers:

```sh
bb memory team-get --team <team-id> --json
bb memory team-save --team <team-id> --expected-id <memory-id> --expected-version <version> --details "<verified context>" --reason "<why>" --json
```

Omit both expected fields only for a first write. The CLI's current project is
the target; managed caller context cannot select another project's memory.
An empty details string clears the matching saved entry.

Team memory links to the current project in the existing store. Managed runtime instructions inject project summaries only; global memory requires explicit CLI scope selection or an explicit record lookup. Other projects stay excluded. The normal version conflict checks still apply to edits. Memories are not copied into team rules automatically. Ordinary threads retain their existing catalog behavior.
- Settings → Memory starts in the selected project scope; global memory
  requires explicit selection. Names/summaries are filtered and paged20 at a
  time through scoped RPC queries, with no all-project preload. Version history
  shows up to20 latest snapshots in the same scope. Edit/delete retain version
  CAS and deletion requires inline confirmation. Team memory links to its
  project store, never a copied rule store.
