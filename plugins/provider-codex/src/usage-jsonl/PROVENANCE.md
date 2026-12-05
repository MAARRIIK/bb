# Codex local rate-limit snapshot fallback

## Reference and license

Reference: https://github.com/sergekostenchuk/codex-limit-bar
Exact reviewed commit: 32ddc3ef9c6d712145fd137e58c1f62150847424 (2026-07-31).
License: MIT, Copyright (c) 2026 Sergey Kosten.
The complete upstream notice is retained in LICENSE.codex-limit-bar.

Reviewed at that commit:

- CodexLimitBar/LimitEventParser.swift
- CodexLimitBar/SessionLimitReader.swift
- CodexLimitBar/LimitSnapshot.swift
- LICENSE

This is an independently written TypeScript implementation of the data approach:
read session/archived JSONL tails, validate token_count rate_limits, and retain a
historical observation. No upstream Swift code, macOS UI, timer, status client,
Reset Radar forecast, or Harnessy material was copied or ported. Test data is
synthetic; no personal sessions, credentials, or tokens are included.

## Existing pipeline and compatibility

The existing host-side getCodexProviderUsage still reads its existing credentials
and requests wham/usage first. Only HTTP failures (except authentication 401),
network/JSON failures, or malformed usage responses invoke this reader.
Successful live responses, missing CLI, API-key authentication, absent login,
and expired authentication retain their existing behavior.

The fallback receives the already resolved accountId and resolveCodexHome result.
It never opens auth files or derives identities from tokens, email, session ID,
directory names, or token counts. It runs in that host maintenance call, without
a new monitor or background process.

The provider's existing passthrough wire schemas preserve the optional
observedAt (epoch milliseconds) and source: local-jsonl metadata. The existing
Codex usage-source validates and forwards observedAt into UsageMeasurement;
absent observedAt retains compatibility with older live providers.
No shared contracts, host registrations, package files, or dependencies changed.

## Data and identity boundaries

Only event_msg / token_count records are accepted. Root timestamp must be a
valid ISO datetime with timezone. Numeric timestamps are not guessed.
resets_at is epoch seconds, converted to milliseconds after validation; a
millisecond value in that field is rejected. used_percent must be finite and
within 0..100; window_minutes must be a positive integer no greater than a year.
A window missing any of these fields is omitted, never replaced with zero or
100 percent. remainingPercent is derived only from a valid used_percent.
Resets are reported exactly as recorded; they are never rolled forward.

Legacy missing limit_id means the general codex pool. Explicit other pools
remain separate; the host fallback requests only codex. It never joins primary
and secondary windows from different observations. Selection orders valid
snapshots by recorded timestamp descending, source path ascending, byte offset
descending. The newest selected observation is then checked for expiry; older
observations are not resurrected when its windows expire. A partial observation
can retain a complete, unexpired sibling window.

The reviewed upstream format does not guarantee an account identifier.
An explicit rate_limits.account_id, when supplied by a source, is validated and
namespaced; absent identity remains unknown. The low-level reader can also take
an explicitly verified sourceAccountKey for a caller-owned isolated source.
The production host wiring always passes sourceAccountKey: null: the shared
Codex home is not proof of account ownership. It requires an exact match to the
already known account. Thus standard anonymous JSONL records are parsed but
cannot replace a known account's failed live request. This is a material source
availability limitation, not permission to assume the current login owned past
sessions. Unknown accounts never merge with known accounts.

## Bounded reads

Only sessions and archived_sessions directly below the explicit Codex home are
visited, through at most four nested directory levels.
Defaults: 32 candidate files, 4096 discovery entries, 256 directories,
256 KiB per tail, 4 MiB total, and observations at most eight days old.
Bounds may be lowered by internal callers, never raised above these hard caps.
Discovery overrun fails closed rather than choosing an OS-order-dependent
partial inventory. Within that bounded inventory, candidate files are ordered
by mtime descending then path ascending. There is no claim of finding the
global newest record outside this bounded search.

Directory and file symlinks are excluded; open uses O_NOFOLLOW/O_NONBLOCK where
available, validates the opened file and canonical path, and closes handles.
Malformed records and partial start/end records are ignored; a record requires
a terminating newline. Read bytes are charged as each read completes, including
bytes consumed before a later read failure. Missing/unreadable logs or no
suitable snapshot preserve the primary error. No full HOME scan occurs.

## Verification

Focused Turbo tests cover malformed JSON, truncated and bounded tails,
out-of-order records, deterministic ties, timestamp/reset units, invalid and
missing windows, account/pool isolation, expiry, archive discovery, symlinks,
file/byte/traversal budgets, the real maintenance fallback call, primary HTTP
success, authentication 401, and observedAt through the existing wire schema
and usage RPC. These use synthetic data and mocked HTTP/credentials; live
provider endpoints and real user sessions are not exercised.
