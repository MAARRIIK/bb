# M2a: explicit current-account binding

Status: the minimal M2a source gate is verified. This is explicit current-account execution for AIDE-9, not the three-profile registry, live-provider conformance or acceptance of all 41 functions.

## Identity and execution

An explicit capture in a ready project environment asks its connected host to confirm the current Codex ChatGPT user and workspace. The server persists metadata only. Public responses expose the binding ID, host, provider, revision, profile kind and timestamps; native subject IDs, the profile fingerprint and credentials remain private.

The host uses the official external-token interface in a dedicated ephemeral app-server process. The candidate credential remains in host memory and the process cannot reload a different native login. Backend account evidence must match both user and workspace. A local email, token hash or workspace-only response is insufficient. A false ordinary-usage flag can confirm identity but does not authorize or replenish usage. Stable Codex 0.174.0 or later is required for this bound path; the existing unbound minimum remains unchanged. Current file-based native credentials are supported; unavailable or unsupported credential sources fail closed.

Only the explicit nativeDirect route is supported here. The final child environment neutralizes known Account Pooler routing and parent markers, rejects unsupported API-key, proxy or custom-backend routes, and pins and checks the effective native configuration. Bound resume does not use automatic provider migration. Refresh must prove the same user and workspace in another ephemeral process before publishing the replacement token. The whole refresh is bounded and abortable, including the credential read. Missing native identity replies have explicit deadlines. Failure closes the owner without selecting another account.

The provider freezes this target for construction, model listing, turns, steering and reconstruction. Stop revokes refresh immediately, cancels pending construction and waits for process termination before acknowledgement. This is process-owned authentication, not an operating-system sandbox or isolation from arbitrary same-UID code. M7 retains that separate boundary.

## Durable ownership

Migration 0181 adds the account metadata registry and immutable private thread bindings. Accepted team requests snapshot every explicitly selected role binding. Historical requests retain NULL; neither migration nor replay invents a current account for them.

New conversations bind atomically before their first queue or dispatch. A pending conversation without an environment can bind only to an explicit known placement host; actual environment host/provider are checked again before runtime work. A conversation with native history cannot silently adopt a new binding. Forks preserve the exact source binding; explicit replacement or clearing is rejected. Provider transfer of a bound conversation requires a separate conversation.

Role launch, delegation, queued admission, continuation and runtime preparation validate the accepted snapshot and its active registry entry. Revocation or host/provider drift prevents further dispatch. Raw result audit and Stop repair remain available. No account is inferred from there being only one configured login.

## Shared surfaces

The existing server, SDK and CLI share explicit capture/list services. Listing is metadata-only, works offline and returns at most 200 active records for the environment's host and provider. Capture requires a ready environment and compatible connected host. Future root creation uses a configured host/provider account registry default when selection is omitted; otherwise it remains unbound. Explicit null bypasses the registry default. Source-bound forks retain their source identity.

Account-selected model requests use the same confirmed account service and bypass the unbound host catalog cache. Creation uses that catalog for default, selected model and option checks without a provider fallback. M2b.03 adds owner-only registry metadata, soft removal/restore and future-only defaults on stable binding references. UI composition remains M5 work; live-provider acceptance is separate.

## Verified evidence

Artifacts are under `thread-storage/thr_7ajygdhekk/team-implementation` unless otherwise noted. Counts describe the named runs, overlap, and must not be added as unique coverage.

- `m2a-observed-identity/db-reopen-final.json`: 966 DB cases, including concurrent SQLite writes, populated migration/repeat migration, accepted role maps, pending placement, bounded active listing and exact request/thread/queue snapshots after closing and reopening a SQLite backup. Legacy NULL is preserved.
- `m2a-server-final.json`: 245 selected server cases covering binding services, runtime configuration, model catalogs, provider transfer, managed teams, bound role launch/delegation, and legacy creation behavior. This is not the full server suite.
- `m2a-final-checks.log`: 16 type and type-aware lint tasks passed across server, domain, DB, server contract, runtime, SDK, CLI and Codex.
- `m2a-public-checks.json`: 134 focused contract/SDK/CLI/public-server cases and four package typechecks passed before final integration.
- `m2a-codex/full-enabled-final.json`: the full 749-case Codex suite passed after capability activation. The earlier `final-evidence.json` records 52 focused cases and source snapshots before the two flags changed. Controlled checks include same-workspace user changes, refresh, timeouts, Stop during construction and refresh, actual native-child exit/rebuild, and recorder sentinels. An independent source review closed the identified Stop/deadline findings.
- `m2a-codex/capability-evidence.json`: both Codex capability flags are enabled; 69 focused cases and type/lint checks passed after activation. Actual handshake and declaration registration confirm the enabled flag, without a live provider call.
- `m2a-codex-runtime-seam-final.json`: four hermetic scenarios run actual AgentRuntime, the compiled Codex bridge and its worker against a local synthetic CLI. Capture, models, start, turn and fresh-runtime resume keep the same identity; an auth-file change does not switch the existing owner. Fresh resume with another user refuses dispatch. Pool/parent variables are absent from final native environments; key/proxy routes refuse native launch.
- `m2a-{protocol,runtime}-regression-final.json` and `m2a-{host-contract,daemon,sdk}-regression-first.json`: 413 selected transport/runtime/daemon/SDK cases passed. Host protocol is 289; other adapters default the capability to false.
- `/tmp/bb-m2a-create-bindings-tests/dispatch-results.json`: 19 create cases passed, including a real fake-host start command carrying the exact snapshot and a SQLite guard before the first queue. The earlier legacy create run passed 31 cases.

`m2a-schema-drift.log` reports no schema changes; `m2a-server-build-r1.log` records a successful server build. SDK/CLI and contract checks remain separate evidence; server tests overlap their public route cases. Source review found no remaining concrete issue in the scoped binding path after the Stop/deadline fixes.

No live login, inference, API spending, real reset or IDE installation was performed. M2b still owns independent profiles and complete account/usage/reset conformance. M3 owns ordinary project-chat routing; M5 owns the full account/editor UI; M6 and M7 retain reset and release/isolation gates. Closing M2a does not close those requirements or any whole multi-milestone feature row.
