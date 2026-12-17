---
kind: instruction
title: bb Guide — Providers
summary: Command reference for discovering providers and models.
intent: Provide complete provider command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---

Provider commands

Providers are agent backends (e.g., codex, claude-code). Each supports different models.

bb provider list [--machine <id-or-name> | --environment <id>]
List available providers
bb provider models [providerId] [--machine <id-or-name> | --environment <id>]
[--project <id>]
[--selected-model <model-id>] [--account-binding <id>]
List models for a provider

Use these before spawning threads if you are unsure which provider or model to use.
`--host` is an alias for `--machine`. Machine and environment selectors are
mutually exclusive because an environment already selects its machine. When no
selector is supplied, both commands intentionally inspect the server machine.
`bb guide threads` describes how `bb thread spawn` picks a default provider and
model.

Some providers read their models and options from the directory they run in
(Pi, and opencode's project-level agents, for example). `--environment` lists
what the provider reports in that environment's directory. `--project` lists
what it reports in the project's checkout on the chosen machine, which is what
a new thread in that project is offered; it cannot be combined with
`--environment`. Other providers answer the same for every directory.

When a provider's models declare options (a mode, an on/off switch), `bb provider
models` lists them under the table with their ids, values and defaults; `--json`
carries them per model as `sessionOptions`. Choose values at creation with
`bb thread spawn --option <id>=<value>` and on an existing thread with
`bb thread options --set <id>=<value>`. A model may accept only some values
(`fixed: true` on an on/off option, or a shorter `values` list): a spawn
without `--model` starts on a model that fits the chosen options, and a spawn
whose `--model` cannot run with them is refused with the name of one that can.

Service tiers are provider-defined ids. `bb provider list --json` reports each
provider's `serviceTiers` ({id, label, description?}); `default` always means
the provider's standard tier. A model may narrow that list: `bb provider
models` shows a Service tiers column, and `--json` reports
`supportedServiceTiers` per model (absent when the provider does not report
tiers per model, in which case the model accepts every tier the provider
lists). Pass a tier id to `--service-tier`; a tier the provider does not list
is rejected.

Model lists answer from the machine's last stored list. A request for a list
more than a minute old starts a background refresh, and open model pickers
update when it changes the list. The first request after a quiet period can
therefore return a list that is hours old. A provider whose refresh keeps
failing or timing out keeps answering from its last stored list.

When no list can be served, bb provider models prints the failing provider,
the failure code, and the underlying host message on stderr, then reports the
empty catalog on stdout. The model pickers show the same underlying message
beneath their summary line.

Account bindings

Machine/provider usage is not a selected-profile quota report.
SDK system.usageLimits accepts only hostId/providerId/refresh/signal; account
selectors are rejected before HTTP, and the HTTP endpoint rejects them too.
Codex bound sessions validate quota identity inside their private native child.
A public per-profile usage dashboard is separate work; do not substitute the
ambient machine account's usage for a selected accountRef.

bb provider account list <providerId> --environment <id> [--json]
bb provider account capture <providerId> --environment <id> [--json]

List returns up to 200 newest active bindings on that environment's machine;
metadata remains readable offline and does not confirm the currently signed-in
account. Capture is an explicit current-account check in the exact ready
environment and provider, requiring a connected updated machine and provider
support. Unsupported providers fail closed. No binding is captured automatically.
Responses contain opaque binding metadata, never provider account identities or
credentials. Use a returned bindingId with `bb thread spawn --account-binding
<id>`; omission uses a configured account registry default for a future root
thread on the resolved machine/provider, otherwise it stays unbound.
`--current-account` explicitly bypasses that default (SDK: accountBindingId:null).
Forks and continuations
inherit the source conversation's exact binding; replacing or clearing a bound
source is rejected. The binding must match its machine and explicit provider.
Existing conversations are never enriched automatically.
SDK: providers.accountBindings({ environmentId, providerId }),
providers.captureCurrentAccount({ environmentId, providerId }), and
threads.spawn({ ..., accountBindingId }).

Captured account registry

bb provider account registry list <providerId> --expected-host <id> [--environment <id>] [--json]
bb provider account registry rename <providerId> <accountRef> [name] --environment <id> --expected-host <id> [--json]
bb provider account registry remove <providerId> <accountRef> --environment <id> --expected-host <id> [--json]
bb provider account registry restore <providerId> <accountRef> --environment <id> --expected-host <id> [--json]
bb provider account registry default <providerId> <accountRef|none> --environment <id> --expected-host <id> [--json]

These owner-only operations edit server metadata for an already captured account.
accountRef is the stable bindingId, scoped to one machine/provider. Create an
empty native profile below, authenticate explicitly, then capture to add it.
Registry list returns up to 200 newest entries including removed/revoked entries,
the default reference, and adapter capabilities. It works offline and does not
confirm current native availability. accountBinding requires an enabled available
adapter with confirmed identity support; isolatedProfiles additionally requires
registered-profile support. Other paid connection routes are unchanged.

Names are trimmed, limited to 120 characters and reject control characters;
omitting name clears it. Remove hides the entry from new selections without
deleting credentials, logging out, revoking, or changing accepted snapshots.
Restore reuses that reference; it cannot undo revoke. Remove/revoke retains a
default reference so future implicit selections fail explicitly, without fallback
to current, another profile or another provider. Explicitly choose a different
default or use none to clear it. Defaults affect only future root conversations;
children, forks and accepted/running work retain their original selection.
SDK: providers.experimental_accountRegistry.list/rename/remove/restore/setDefault.
Reads require providerId and expectedHostId; environmentId is optional for an
explicit machine registry before provisioning. Mutations additionally require environmentId and
take accountRef (nullable only for setDefault), rename takes nullable displayName.
Registered profile creation, authentication and revocation use the lifecycle below.

Every registry response also includes required policy: server protocol requirement,
host connection/compatibility/platform, signIn provider/platform support and the
public source gate. publicStartEnabled is true only on an updated, connected
supported Codex host; startBlocker is null there and reports the first blocker
elsewhere. The source gate has no configuration or environment override.
This snapshot is not a native readiness proof. Windows native auth is unsupported;
darwin/linux/wsl implementation support does not certify installed/live execution.
Unknown or disconnected hosts have no trusted platform. Metadata remains available
offline. policy.logout.supported follows the same host auth gate. On supported Codex hosts, profileUsage.scope is verified_profile. Live quota
reads check the registered profile, account identity and host session. Missing
or mismatched readings leave that profile's limits blank. Other providers
retain machine_provider_only. Pass --name to persist a Codex label at creation.
The SDK accepts displayName in providers.experimental_accountProfiles.create.

Registered account profile lifecycle

bb provider account profile list <providerId> --environment <id> [--expected-host <id>] [--json]
bb provider account profile create <providerId> [--name <name>] --environment <id> [--expected-host <id>] [--json]
bb provider account profile revoke <providerId> <profileId> --environment <id> [--expected-host <id>] [--json]
bb provider account profile logout <providerId> <profileId> --environment <id> --expected-host <id> --client-request <id> [--json]
bb provider account capture <providerId> --environment <id> --profile <profileId> [--expected-host <id>] [--json]

These experimental operations require owner access and an updated connected
machine with registered-profile support. Profiles are isolated, host-local
provider homes identified by opaque IDs. Create makes an empty profile; it does
not authenticate, capture an account, or run inference. No home path, arbitrary
environment or credentials are accepted or returned. The owner sign-in commands below provide the explicit authentication path; a
public account-management screen is separate work.

List and create accept an optional expected host ID and reject a moved environment
before native RPC. Account UI always pins the selected host; legacy callers may
omit the pin. Both return the host ID with profile metadata. Registered capture
and revoke first list once to freeze that host, then send the exact profile and
expected host. Keep both IDs for retries and pass `--expected-host`; an environment
moved to another machine fails before the provider call. Omitting `--profile`
retains the existing current-account capture. Failed registered capture never
falls back to current, another profile or an unbound catalog.

Revoke permanently denies that exact machine/provider/profile on the server
before asking the host to revoke it. An unconfirmed host response returns an
error and list reports `revoking`; retry revoke with the same IDs to finish.
`revoked` confirms host acknowledgement. Revocation does not retarget accepted
work to another account. A lost create response may leave an extra empty profile;
list before creating another. Create is not automatically retried.

Native Codex logout uses the same durable auth keeper as sign-in, pinned to the
exact profile, host, operation and stable client request ID. It calls native
account/logout, verifies account/read is signed out, then requires native writer
retirement before reporting logged_out. Unknown retirement remains uncertain;
retry or inspect the exact run. Replay never starts another operation. The
immutable binding and owner remain; selected-profile catalogs and new admissions
fail until a fresh same-owner sign-in is captured. Logout does not revoke the
profile or hide its registry entry. Unsupported adapters and Windows fail closed.

SDK: `providers.experimental_accountProfiles.list/create({environmentId,
providerId,expectedHostId?})`, `.revoke({environmentId,providerId,profileId,expectedHostId})`,
and `providers.captureCurrentAccount({environmentId,providerId,
accountProfile:{kind:"registered",profileId},expectedHostId})`. List states are
`registered`, `unavailable`, `revoking` and `revoked`. Public binding metadata has
`profileKind` and a required nullable `profileId`; current bindings use null.

`bb provider models <providerId> --environment <id> --account-binding <id>`
confirms the model catalog for the selected binding in that exact environment.
Before provisioning, use --machine <id> --project <id> instead of --environment,
or SDK providers.models({hostId,projectId,providerId,accountBindingId}).
A mismatched, revoked, changed or unsupported binding fails instead of returning
an unbound cached catalog. SDK: providers.models({ environmentId, providerId,
accountBindingId }). The binding does not change the provider's logged-in account.

Enabling and disabling providers

Manage agents in Settings → Providers. Install provider plugins in Settings →
Plugins.

bb provider disable <id>
bb provider enable <id>
bb provider list --all

Disable hides one provider from pickers and the ordinary list and rejects new
sessions and turns. It preserves its CLI, plugin, siblings and thread history;
in-flight turns can finish. Enable also enables its supplying plugin if needed,
while preserving other providers' individual opt-outs. list --all shows the global
catalog including disabled plugins, without machine/environment selectors.
SDK: providers.catalog() and providers.setEnabled({ providerId, enabled }).
Enable restores automatic discovery, so installed-only agents again appear only
where their CLI is installed. Disabling the default clears its selection; new
threads use the next enabled provider in saved order, including in projects whose
last-used provider is disabled. Explicit or existing-thread choices never
silently switch.

Provider-native memory can be controlled on the Settings → Plugins → Codex
provider and Settings → Plugins → Claude Code provider pages, or with
`bb plugin config provider-codex set memoryEnabled false` and
`bb plugin config provider-claude-code set memoryEnabled false`. Codex memory
controls both recall (`memories.use_memories`) and future generation
(`memories.generate_memories`). Claude Code memory controls native auto-memory
reads and writes (`autoMemoryEnabled`). Both preferences default on and apply
when a provider thread is started, resumed, or forked; they do not interrupt
an active turn. These settings are separate from bb's optional Memory plugin,
an official plugin bundled with the app.

Provider-native subagents can also be disabled on those provider pages: Codex
loses its native multi-agent feature and Claude Code its native Task tool. The preferences default off and apply
when a provider thread is started, resumed, or forked; they do not modify the
provider's global configuration.

Claude Code's native Workflow tool can be disabled separately on its provider
page. This preference also defaults off and applies to newly started, resumed,
or forked provider sessions. Claude Code plugin settings (`disable1MContext`,
`chromeEnabled`, `artifactsEnabled`, `sandboxEnabled`,
`fullAccessApprovalsEnabled`, `commandDescriptionsEnabled`) are set with
`bb plugin config provider-claude-code set <key> <value>` and documented in the
claude-code-provider skill.

Automatic retries after provider overloads, server or connection errors, and
subscription-window limits come from the bundled Provider retry plugin
(`bb provider-retry status`); see `bb guide plugins`. For a manual retry of a
failed turn, use `bb thread retry`.

Known ACP agents can appear automatically when their CLI is installed on the
host. For example, opencode, omp, Grok Build's grok CLI, or Hermes' hermes CLI
on PATH appears as provider acp-opencode, acp-omp, acp-grok, or
acp-hermes-agent. The acp-provider skill covers OpenCode launch settings,
OpenCode Go usage, and per-agent compaction support.

bb indexes the native user and project skill roots for Codex, Claude Code, Pi,
Cursor, OpenCode, omp, Grok Build, and Hermes Agent. This includes compatibility
roots such as .agents/skills and .claude/skills when the provider supports them.
It also includes project ancestor roots for providers that search to the Git
repository root. Configured Pi, omp, Grok, and Hermes directories are included.
Enabled provider plugins also contribute skills to the selected provider's `/`
command menu. `bb skill list` shows the native skills of every enabled,
installed provider that declares skill roots. Each skill's providers field names
every such provider that reads its file; a file that more than one reads (for
example under ~/.agents/skills) is listed once, as shared.

ACP agents (acp-*), including custom agents set in the ACP providers plugin's
customAgents setting, are documented in the acp-provider skill.

Top-level customModels in the app data-dir config.json adds extra picker
entries. Each entry has a providerId (a built-in provider id or any acp-*
provider id), a model id, and an optional displayName. bb skips an invalid
entry with a warning. The entry then appears in bb provider models output and
in the model picker, but the provider must still accept the id: claude-code
and codex accept unlisted ids, while an ACP agent can reject an id it does
not know at session start. OpenCode rejects unlisted ids, so add an OpenCode
model to the OpenCode config instead. Edit the JSON and run bb-app config
refresh; there is no set/unset CLI surface. The streamerMode
General setting hides every entry from these lists; see the customization
chapter.

Use top-level sharedSkillRoots for one provider-neutral skill collection. The
user and project paths use the same relative-path rules. bb indexes these roots
as read-only sources. It then injects the selected skills into all providers.
The bb user and project roots keep higher precedence than matching shared roots.

Use --selected-model to discover an unprobed model's reasoning choices and
include a selected-only model; ACP probes only that model and caches the result.
Each model reports reasoningDiscovery: unknown means its choices have not been
discovered yet, and known with an empty supportedReasoningEfforts list means it
has no selectable reasoning levels. Sending never waits for discovery. When the
cached catalog lists a model without the thread's reasoning level, BB leaves
reasoning out of the provider request and the agent keeps its own setting.

Codex owner sign-in

bb provider account profile sign-in start <profileId> --environment <id> --expected-host <id> --client-request <id> [--json]
bb provider account profile sign-in status <runId> [--json]
bb provider account profile sign-in continue <runId> [--json]
bb provider account profile sign-in cancel <runId> [--json]
bb provider account profile sign-in capture <runId> [--json]

Public start is enabled on connected supported hosts after the source/recovery
gate; Windows native auth remains unavailable. These routes require the
server owner. Paired-machine and verified plugin credentials are rejected. Known
agent CLI context is denied as a defense, without claiming isolation from another
process running as the same OS user on an auth-disabled local server. No model
tool is registered for sign-in.

Start requires an existing Codex profile without native auth, the original host and a stable
client request ID. Reuse that ID after a lost response: replay returns the same
run metadata and never starts another login. Status returns a transient browser sign-in URL to the owner. Open it on the machine running Codex and choose the intended account. Terminal and --json output are
transient owner output; do not save them in conversations, debug traces or
artifacts. There is no automatic polling, retry, capture or profile fallback.

Successful native login waits for explicit capture. Capture confirms the exact
registered profile identity through the existing immutable binding creator.
An existing profile can authenticate again only as its original owner. Capture
reuses the same immutable binding; another account requires a new profile.
Repeating a committed capture returns that binding without another credential
probe. Status/cancel/capture accept only runId and retain the original host scope
after an environment moves or disappears. Unknown writer retirement or a changed
session remains action-required and keeps its lock; a new epoch does not prove
that the old process stopped. Revoke denies access first, cancels the exact old
sign-in and requires its quiescence before physical profile revocation. An
unconfirmed physical response can be retried against the original frozen host.
Continue observes the exact existing browser sign-in run through the same status
service. It accepts only runId, does not submit a code or start another login,
and does not capture automatically. Failed, expired and uncertain remain explicit
run states in SDK results; start/continue/status/cancel CLI commands preserve that
snapshot and exit non-zero in text and JSON. HTTP errors preserve a safe code
and contain no request/native error details. All account routes, including
unauthorized responses, are no-store.
SDK: providers.experimental_accountProfiles.signIn.start/continue/status/cancel/capture
and providers.experimental_accountProfiles.logout({environmentId,providerId,profileId,expectedHostId,clientRequestId}).
Logout returns the same typed auth-run response with operation:logout. Continue,
status and cancel accept that exact runId as well. The UI stores only the
scope, request ID and run ID for recovery; browser links stay transient and are
removed at their deadline.
## Private WEB profiles and manual sign-in

`bb web catalog` reports four website entries independently of CLI/API model providers. The shared experimental provider plugin supports Claude Web, Kimi Web and Qwen Web for text and DeepSeek Web for text or approved workspace actions. Each route requires an explicit matching private profile. Inspect the running catalog for disabled or missing adapters. The website model, authentication and quota remain unverified.

- `bb web list --host <id>`: read exact profile IDs, revisions and lifecycle states without cookies.
- `bb web create --host <id> --provider <claude-web|kimi-web|qwen-web|deepseek-web> --name <label>`: create a distinct signed-out account profile.
- `bb web login <profileId> --revision <n> --host <id> --desktop <id> --generation <id>`: open a native manual sign-in window on that profile's exact host and selected desktop snapshot. Read window IDs with `bb browser instances --host <id>`.
- `bb web finish <profileId> --revision <n>`: close that sign-in window and retain its local session. The result is `unverified`, never an authentication assertion.
- `bb web cancel <profileId> --revision <n>`: retire the exact sign-in generation and close its native resources. A late start cannot reopen the cancelled attempt.
- `bb web status <profileId> --revision <n>`: observe the native session; no login is started. Manual sign-in windows expire after 15 minutes.
- `bb web logout <profileId> --revision <n>`: close this profile's auth windows and conversation views, revoke their control, clear its local cookies/storage and rotate its storage generation. Other profiles and the shared browser are untouched. This is local session logout; it does not assert revocation of every server-side vendor session.

All lifecycle commands accept an explicit complete `--host/--desktop/--generation` tuple for owner recovery after a native window changes; partial targets are rejected. Login requires it. Cross-host targets are rejected. Missing original owner metadata cannot confirm logout. Stale profile revisions fail without selecting another account. `cleanup-required` blocks routing and another login until explicit logout retry confirms the same storage rotation; status is not cleanup approval.

Settings → Providers → WEB profiles and the onboarding WEB section call the same `sdk.experimental_webConnections.catalog/list/create/action` service. Owner access is required; machine credentials cannot read or change profiles. Cookies/session storage stay in per-profile, per-server native partitions on the selected host, never in API/CLI output. Passwords, MFA and CAPTCHA are entered manually; password autofill and automatic password entry are disabled. After a private native view is lost, it requires explicit profile reconnect and cannot fall back to the shared browser.

For each website, finish manual sign-in first, then select that private profile in the thread's WEB panel. CLI: `bb deepseek-web connect --thread <id> --profile <profileId> --host <id> --desktop <id> --generation <id>`. Re-authorizing or logging out retires the prior session generation and invalidates its route/receipts. Pre-private shared bindings are preserved for explicit disconnect and private reconnect.

Refresh status in the WEB panel refreshes private profile readiness and the exact native window snapshot; connection remains an explicit action. New blocked exchange receipts can carry `diagnostic.code`, `sendOutcome: not_sent|unknown`, and `automaticRetry: false`. Once Send may have started, inspect the existing conversation before another explicitly requested exchange. Old receipts without diagnostics do not grant permission to resubmit. Stop/profile-generation changes fence late results; raw browser errors are excluded from new exchange diagnostics. Website availability is not verified account quota or model identity.


## Exact-account quota foundation (M6.01–M6.03)

Settings → Providers → Source account usage mounts the same Provider usage settings
component as Installed plugins → Provider usage. Both read one plugin-owned cache;
there is no second collector or summed quota counter. Known provider-issued owners
are deduplicated across the broad inventory, while unknown identities remain
separate. An explicit machine selection can inspect that machine's local source.
A local account label or isolated auth profile never proves ownership of ambient
machine limits: registry profile usage remains explicitly unsupported.

Owner-only `sdk.experimental_quota.inventory/read/ledger` and `bb quota sources`,
`bb quota read --target '<exact target JSON>' [--refresh]`, `bb quota ledger <accountRef>`
use the same source. Inventory is cheap by default. Use `bb quota sources --live`
or `sdk.experimental_quota.inventory({live:true})` for the two-minute Provider Usage
cache and collection on a miss. Use `--cached-observations` for saved data only. A target
pins machine, plugin, resource, provider and nullable accountKey; refresh requires
known identity and producer capability. Identity is checked before collection and
again after await. A changed target returns conflict, never another account.

Each window retains its own kind, duration, amount timestamp, reset instant,
precision and measurement source. `experimental_evaluateQuotaWindow(window, now,
available)` from the Plugin SDK root returns remaining/freshness/authority. A newer
header does not freshen an older amount. Future observations are clock-skew; passed
reset instants require rereading and never manufacture 100% quota. Approximate,
unknown, stale, unavailable and unsupported values cannot authorize reset.

Migration206 adds durable exhaustion epochs, reset operations and audit events.
Manual and auto callers share one immediate SQLite claim per trusted account owner
and exhaustion epoch; the claim fixes one operation, credit and idempotency key
before any consume. Only fresh authoritative positive recovery opens a later epoch.
Unknown outcomes survive restart and fence new credits. Explicit reconciliation
uses the same key and the existing version-gated Codex adapter, with exact binding,
transport lease and authoritative readback. Its 60-second reconciliation ceiling
never releases the uncertainty fence. No raw adapter errors are persisted.

This is the bounded source/controlled-adapter foundation. No public consume route,
real account reset, scheduler auto opt-in, live vendor claim or installed-IDE update
was introduced by the foundation alone. The native controls below complete the
manual and account opt-in integration; installed/live acceptance remains in M8.

## Native reset controls and account opt-in

Settings → Providers → Source account usage → Сброс лимитов Codex and
`experimental_quota.resetTargets/resetState/resetManual/resetReconcile/resetPolicy`
share the owner-only `/quota/reset/*` service. Select a bound conversation/account.
Only an already open, current bound Codex App Server 0.174.0 session can authorize
this path. Host protocol296 is required; old295 hosts cannot perform it. No ambient
profile fallback, automatic native login or paid-credit purchase. Unknown count is
`—`; only one fresh authoritative exhausted window is needed, while other unknown
windows cannot prove positive recovery. Read/refresh never consumes a credit.

`bb quota reset targets`; `status --thread <id> --account <binding-ref>`;
`consume --thread <id> --account <binding-ref> --request <uuid> --confirm`;
`reconcile <original-key> --thread <id> --account <binding-ref>`;
`auto on|off --thread <id> --account <binding-ref> --revision <n>`. Reuse the exact
request UUID after timeout. UI retains it in sessionStorage; changing account
never reuses another account's intent. Confirmation permits at most one eligible
credit for that logical operation; quota is always reread, never set optimistically.

Auto is OFF until the user explicitly enables the selected account. Policy revisions
and frozen binding are checked inside the same immediate SQLite admission claim.
Disable, Stop, logout/rebind or provider disable block new claims; begun uncertain
operations retain their key and reconcile even after auto is disabled. A changed
binding never silently inherits opt-in. Pending reconciliation stops retrying after
the adapter's60-second ceiling but never releases the uncertainty fence.

Tests use synthetic grants/native responders only. Agents must never redeem real
grants or enable auto-reset in the user's installation, including QA/M8.


The quota panels share the selected native thread/account and reset state between Models and accounts and Usage and limits. Refresh only reads. Manual reset requires fresh provider data, an eligible credit and explicit confirmation. Unknown counts and stale windows remain visible; a timer never restores quota. Auto opt-in is OFF by default and specific to the selected account. A disconnected saved policy can still be disabled. After an interrupted reset, reconcile its original operation instead of creating another request key.

## Isolated Kimi Code and Qwen Code on Docker Desktop

Use `bb acp subscriptions isolate work --provider kimi --machine <host-id>`
or substitute `qwen`. The same provider flag applies to `subscriptions project`.
The three isolated RPCs below accept an optional family (`agy` by default,
`kimi` or `qwen`). Volumes are named `bb-<family>-home-<slug>`. Select the
provider and account in a new chat. Login and model availability require
separate verification. Kimi opens its login command and Qwen opens its CLI.
The launcher never pulls images or falls back to the host CLI.

Prepare a clean Docker build context with only `bridge.mjs` and
`Dockerfile.subscription` from `plugins/provider-acp/isolated` and the
unpacked CLI package including its dependencies under `cli/`. Use
`@moonshot-ai/kimi-code@2.7.3` or `@qwen-code/qwen-code@0.28.4`.
Exclude personal settings, history and credentials. With a local
`node:22-bookworm` base, run `docker build --network none --pull=false -f Dockerfile.subscription --build-arg FAMILY=kimi -t bb-kimi-isolated:2.7.3 .`
or use `FAMILY=qwen` with `-t bb-qwen-isolated:0.28.4`.

## Isolated Antigravity on Apple silicon

With Docker Desktop running and both local images built, use
`bb acp subscriptions isolate work --machine <host-id>`. Omit
`--machine` to register without opening interactive login. Use a distinct
lowercase slug for each account. Reusing the same slug reopens the same
volume on that Docker engine. Select `Antigravity · work` per conversation.
The provider-acp plugin RPC `configureIsolatedAntigravity({name, family?})` returns
`{providerId, created}`. If `created` is false, choose a different name for a new
account. Use `signInIsolatedAntigravity({name, hostId, family?})` for an explicit
sign-in to the selected profile. Terminal creation does
not verify Google login. No Mac project directory is mounted by default. A profile
uses persistent Docker volume `bb-agy-home-<slug>`. Removing the custom
agent does not delete the volume. Anyone with control of Docker on this
machine can access volumes. This is profile separation, not OS user separation.

Use `bb acp subscriptions project work --machine <host-id>` to inspect access. The optional
`--directory /absolute/project/path` grants the selected profile read access
to the whole directory (including hidden files) only on the specified
machine. Choose a directory without secrets. Only new chat sessions with an
exact matching working directory get the read-only mount at /workspace.
Login and catalog discovery stay separate. Use `--detach` to remove access
for future sessions. Running sessions retain their mounts until they end.
With the provider-acp plugin RPC `isolatedAntigravityProject({name, hostId, project})`,
omit project to inspect, pass the path to grant, or pass null to detach.
These controls require a matching IDE and provider bridge build.
