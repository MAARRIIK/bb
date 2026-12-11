# Provider account UI contract and packaged auth gates

M2b.07 freezes the experimental source contract for M5 callers. It does not accept the complete account manager: native logout, selected-profile quota API, installed UI and live account acceptance remain open. Public sign-in start stays source-disabled in `PROVIDER_PROFILE_SIGN_IN_START_ENABLED`; listing profiles or advertising registered-profile maintenance never enables login.

## One owner API

Core UI must use the existing SDK through the same owner HTTP routes and services as the CLI. No UI-specific auth process, credential store or native-home selector is permitted.

| Action | SDK under providers | bb provider account | Effect |
| --- | --- | --- | --- |
| Registry | experimental_accountRegistry.list/rename/remove/restore/setDefault | registry list/rename/remove/restore/default | Safe metadata, immutable accountRef=bindingId, exact environment/provider/expectedHost |
| Empty profile | experimental_accountProfiles.list/create | profile list/create | Host-local opaque profileId; create does not authenticate |
| Revoke | experimental_accountProfiles.revoke | profile revoke | Permanent deny before host acknowledgement; list may remain revoking |
| Native logout | experimental_accountProfiles.logout | profile logout | Always rejected with account_profile_logout_unsupported; not implemented |
| Login lifecycle | experimental_accountProfiles.signIn.start/status/continue/cancel/capture | profile sign-in start/status/continue/cancel/capture | Existing durable keeper operation; production start OFF |
| Identity capture | captureCurrentAccount | capture | Publish binding only after exact identity proof |
| Bound catalog | models with accountBindingId and environmentId | models --account-binding --environment | Never fall back to ambient account |
| Thread selection | threads.spawn with accountBindingId | thread spawn --account-binding or --current-account | Snapshot selected identity before first queue admission |
| Machine usage | system.usageLimits with hostId/providerId | bb settings usage | Ambient machine/provider usage; rejects account selectors |

Registry mutations return the same `ProviderAccountRegistryResponse` as list. Required `policy` is separate from adapter `capabilities`:
- `requiredHostDaemonProtocolVersion` is the current server wire requirement (293 here).
- `host.connected` means a hub connection with an active, unclosed, unexpired matching DB session; `host.compatible` uses the real protocol compatibility predicate. Platform comes from that hub session, never caller metadata; offline/stale sessions expose null.
- `signIn.providerSupported` requires the enabled available Codex adapter with current-account and registered-profile maintenance. A different adapter cannot acquire the Codex-only login route by declaring maintenance.
- `signIn.platformSupported` describes the implementation path: darwin/linux/wsl true, win32 false, unknown/null unknown. WSL denotes a Linux process, not native Windows. This is not a platform execution certificate.
- `signIn.publicStartEnabled` is strictly false. `startBlocker` has precedence provider_unsupported → host_disconnected → host_protocol_incompatible → host_platform_unknown → host_platform_unsupported → public_start_disabled. This is a conservative source snapshot, not a complete native readiness check: actual commands still revalidate placement, provider, enrollment, session, profile and recovery authority.
- `profileUsage` is strictly `{supported:false,scope:"machine_provider_only"}`; `logout.supported` is strictly false. Do not label machine usage as the selected profile's quota.
- Registry metadata remains readable/editable offline; policy never invokes host RPC, reads native credentials or changes a paid provider route.

The schema is strict at every policy object. Missing policy, invented successful logout/profile quota, extra native paths and `canStart:true` fail validation. This is an experimental required-response addition: SDK/CLI/UI must ship from the matching source build. Existing host RPC fields and meanings are unchanged, so there is no wire-version increment.

## UI state and errors

A profileId names an isolated native home; accountRef names a captured immutable identity. Neither is a role, provider ID, email or native path. Default applies only to future root threads. Omission selects that default once; explicit accountBindingId:null bypasses it. Removed/revoked defaults fail closed until explicitly changed. Children and accepted work keep the original snapshot.

Sign-in public DTO is `ProviderProfileSignInResponse`: runId/hostId/providerId/profileId/generation/state/deadlineAt/quiescent/reason/capturedBindingId; prompt may appear only in live waiting state. Keep runId and clientRequestId across retries. Continue is the same status observation and does not launch a new worker. Capture is explicit. Cancelled/failed/expired or inventory-found does not prove quiescence. Uncertain/quiescence_unknown must retain exclusion and offer recovery, never a successful login or a silent retry.

All account routes are owner-only and no-store, including failures. Machine/plugin credentials do not confer ownership; invalid/expired owner cookies do not get replaced by another caller identity.
- HTTP400 invalid_request: correct the scope/input; do not retry an unchanged body.
- HTTP403 forbidden: require owner access; do not switch account/provider.
- HTTP409 account_registry_scope_unavailable/account_profile_host_changed: environment no longer matches pinned machine; reload explicit scope.
- HTTP409 account_registry_unavailable/account_binding_unavailable/account_profile_revoked/account_identity_mismatch: selected ref is unavailable; preserve accepted snapshots and require an explicit new choice.
- HTTP409 account_profile_logout_unsupported: no native logout occurred.
- HTTP409 provider_profile_signin_conflict: reuse the original matching operation or explicitly start a new client action after release.
- HTTP409 provider_profile_signin_unavailable/account_operation_unavailable and other allowlisted account errors: unavailable or recovery required; never interpret as approval, login or successful cleanup.

Errors are mapped to static safe messages before serialization. UI must use codes, not provider error text, and avoid persisting device prompts. Late reads must remain associated with their original host/account/generation, not overwrite a newly selected account view.

## Packaged proof and platform gaps

M2b.06 builds `@bb/host-daemon` then `bb-app build:host`. Produced auth worker, ordinary worker, keeper, anchor, CLI and referenced chunks are copied into `packages/bb-app/host-package/host-daemon/dist`; launcher entries are generated into its dist. Compare SHA256 of copied files with daemon build outputs, then run `runtime-auth-provider-packaged.test.ts` with `BB_TEST_AUTH_BUNDLE_DIR` pointing to the copied package directory. The test spawns actual compiled processes, validates recorded argv/digest and frozen launch scope, rejects thread/turn methods, checks metadata-only recording and verifies missing auth worker cannot fall back to an ordinary worker. Provider artifacts/homes are synthetic temporary fixtures, not installed or live accounts.

The package is an enrolled-host staging artifact, not a DMG/DEB/EXE or a complete dependency-installed runtime. Launcher --help checks do not prove enrollment/startup. General package os declarations and Windows launcher path unit tests do not imply auth support.

| Platform | M2b.06 evidence | Remaining gate |
| --- | --- | --- |
| macOS arm64 | Compiled auth worker/keeper/anchor executed from copied host-package artifacts; copy hashes, launcher help and privacy inventory checked | Installed IDE/native vendor/live accounts M8; release packaging M9 |
| Linux arm64 | Same copied worker/keeper/anchor executed in local node:22-bookworm as user node with network OFF; exact run/profile, argv/digest, frozen scope, metadata privacy, native retirement and resource ACK; both launcher help probes passed | Container smoke covers these primitives; full lifecycle matrix, installed daemon and live vendor remain unaccepted |
| WSL | Linux implementation selected by trusted host metadata; no WSL runtime executed here | Real WSL/Linux process proof |
| Windows win32 | Native auth keeper/session/group/inventory/UDS root reject win32 explicitly | Implement and verify equivalent ownership/quiescence/IPC primitives before enabling native Windows auth |

Docker was unavailable during initial inspection and became available before final verification; the existing local Node22 image was used without pulling images or installing dependencies. The Linux proof is a separate bundled Node test-runner smoke using the production manager and copied native artifacts, not the complete macOS Vitest suite. Its source, bundle hashes, pinned image ID, exact command, JUnit and native result are retained in M2b.06 evidence. Reproduce Windows limitation by running the same packaged suite on a real win32 Node host; auth keeper and owner-only sign-in socket root are unsupported. Sources: runtime-auth-keeper-session.ts, runtime-auth-keeper-entry.ts, runtime-auth-keeper-group.ts, runtime-auth-keeper-inventory.ts, runtime-auth-keeper-endpoint.ts, runtime-auth-keeper-anchor-entry.ts and provider-profile-sign-in-socket-root.ts. Do not bypass these guards to obtain a green result.

Distribution proof includes generated package inventory, exact source/build personal-profile bytes and recursive profile credential-key/private-reference checks, not a claim that arbitrary ordinary provider payload recording is metadata-only. Private keeper inventories, native auth homes and credentials are runtime data and are not copied into the package.

## Acceptance left open

M2b.06 is accepted as local packaged proof plus explicit reproducible platform gaps. M2b.07 is accepted as a shared experimental source contract. Full M2b/F19 remains open: M5.03 owns native logout implementation, the account sign-in source/recovery gate and Windows auth implementation gap; an unsupported button alone cannot satisfy its complete account-flow criterion. Public quota per selected accountRef is M6.01; functional/design preview is M5.12 and live/installed acceptance M8.04. M7.02/M9.03 must verify platform behavior before claiming Windows readiness. Any narrower product limitation requires explicit acceptance. No installer is needed to review M5 functionality and design in the IDE.
