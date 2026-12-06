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

bb provider account list <providerId> --environment <id> [--json]
bb provider account capture <providerId> --environment <id> [--json]

List returns up to 200 newest active bindings on that environment's machine;
metadata remains readable offline and does not confirm the currently signed-in
account. Capture is an explicit current-account check in the exact ready
environment and provider, requiring a connected updated machine and provider
support. Unsupported providers fail closed. No binding is captured automatically.
Responses contain opaque binding metadata, never provider account identities or
credentials. Use a returned bindingId with `bb thread spawn --account-binding
<id>`; omission leaves an ordinary new thread unbound. Forks and continuations
inherit the source conversation's exact binding; replacing or clearing a bound
source is rejected. The binding must match its machine and explicit provider.
Existing conversations are never enriched automatically.
SDK: providers.accountBindings({ environmentId, providerId }),
providers.captureCurrentAccount({ environmentId, providerId }), and
threads.spawn({ ..., accountBindingId }).

Registered account profiles

bb provider account profile list <providerId> --environment <id> [--json]
bb provider account profile create <providerId> --environment <id> [--json]
bb provider account profile revoke <providerId> <profileId> --environment <id> [--expected-host <id>] [--json]
bb provider account capture <providerId> --environment <id> --profile <profileId> [--expected-host <id>] [--json]

These experimental operations require owner access and an updated connected
machine with registered-profile support. Profiles are isolated, host-local
provider homes identified by opaque IDs. Create makes an empty profile; it does
not authenticate, capture an account, or run inference. No home path, arbitrary
environment or credentials are accepted or returned. The owner sign-in commands below provide the explicit authentication path; a
public account-management screen is separate work.

List and create return the host ID with profile metadata. Registered capture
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

SDK: `providers.experimental_accountProfiles.list/create({environmentId,
providerId})`, `.revoke({environmentId,providerId,profileId,expectedHostId})`,
and `providers.captureCurrentAccount({environmentId,providerId,
accountProfile:{kind:"registered",profileId},expectedHostId})`. List states are
`registered`, `unavailable`, `revoking` and `revoked`. Public binding metadata has
`profileKind` and a required nullable `profileId`; current bindings use null.

`bb provider models <providerId> --environment <id> --account-binding <id>`
confirms the model catalog for the selected binding in that exact environment.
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
bb provider account profile sign-in cancel <runId> [--json]
bb provider account profile sign-in capture <runId> [--json]

Public start remains source-gated while the owner/security/recovery gate is
reviewed; there is no config or environment override. These routes require the
server owner. Paired-machine and verified plugin credentials are rejected. Known
agent CLI context is denied as a defense, without claiming isolation from another
process running as the same OS user on an auth-disabled local server. No model
tool is registered for sign-in.

Start requires an existing empty Codex profile, the original host and a stable
client request ID. Reuse that ID after a lost response: replay returns the same
run metadata and never starts another login. Status may return the device URL
and code only in its current owner response. Terminal and --json output are
transient owner output; do not save them in conversations, debug traces or
artifacts. There is no automatic polling, retry, capture or profile fallback.

Successful native login waits for explicit capture. Capture confirms the exact
registered profile identity through the existing immutable binding creator.
Repeating a committed capture returns that binding without another credential
probe. Status/cancel/capture accept only runId and retain the original host scope
after an environment moves or disappears. Unknown writer retirement or a changed
session remains action-required and keeps its lock; a new epoch does not prove
that the old process stopped. Revoke denies access first, cancels the exact old
sign-in and requires its quiescence before physical profile revocation. An
unconfirmed physical response can be retried against the original frozen host.
SDK: providers.experimental_accountProfiles.signIn.start/status/cancel/capture.
