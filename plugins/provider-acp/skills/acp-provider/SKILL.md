---
name: acp-provider
description: "Configure or troubleshoot ACP agent discovery, custom models, skills, and compaction in BB."
---

# ACP providers

Known agents can be discovered automatically when their CLI is installed on the
host: `opencode`, `omp`, `grok`, and `hermes` appear as `acp-opencode`, `acp-omp`,
`acp-grok`, and `acp-hermes-agent`. Inspect the target host's catalog with
`bb provider list` and `bb provider models <provider-id>` using its environment
or machine selector.

Agents in the official ACP registry can be added without writing JSON.
`bb acp registry [--refresh] [--json]` lists them with a status: `available`,
`added`, `update available`, `built in` (bb already ships it), or
`manual install` (the agent ships only as a downloadable binary).
`bb acp add <agent-id>` adds the agent as provider `acp-<agent-id>`, or moves an
added agent to the registry's current version while keeping the fields edited
by hand. `bb acp remove <agent-id>` removes it. The plugin's settings page shows
the same list. An added agent is an entry in the `Custom agents` setting that
runs `npx -y <package>` or `uvx <package>` on the thread's host, so the host
needs Node.js or uv. The list is cached for six hours; when the registry cannot
be reached the saved copy is shown with the reason.

## OpenCode setup

Settings → Plugins → ACP providers → OpenCode opens the native sign-in flow
on a selected connected machine. It uses the existing `acp-opencode` provider,
icon and workspace model catalog; no duplicate agent is registered. Install
OpenCode from its official CLI instructions first. The terminal runs
`opencode auth login`; credentials remain in OpenCode's own storage.

CLI: `bb acp opencode status` reports whether the launch matches the native
profile. `bb acp opencode login --machine <host-id>` opens or reuses its running
sign-in terminal. SDK: `opencode.setup` with `{}` and `opencode.login` with
`{hostId}` on this plugin. Login returns `{terminalId}`, not credentials. The
shortcut rejects custom commands, args, environment or cwd. Use that custom
agent's own login procedure instead. Starting a terminal does not confirm
authentication, subscriptions or quota. Refresh the workspace's model catalog
after completing sign-in.

## Subscription account sign-in

Open Subscriptions in the sidebar, or Settings → Plugins → ACP providers →
Open subscription connections. Official Antigravity, Kimi Code, and cloud
Qwen Code are built-in providers in the normal model picker alongside Codex
and Claude; no Add agent step is required. This page is for account setup.
Select the connected machine where threads will run, then choose Sign in. Complete
the agent's account selection and browser/device authorization in the opened
BB terminal. Adding the profile or opening its terminal does not confirm login,
subscription eligibility, or quota. Verify a real model request afterward.

```sh
bb acp subscriptions list --json
bb acp subscriptions add kimi-code
bb acp subscriptions login kimi-code --machine <host-id>
```

Profile ids are `antigravity-acp`, `kimi-code`, and `qwen-code`; resulting
providers are `acp-antigravity-acp`, `acp-kimi-code`, and `acp-qwen-code`.
All three require their actual CLI installed on the selected machine.
The first-run agent page offers Install and Sign in and checks cached credentials
over ACP without sending a model prompt. The presence of npx alone is not
readiness. Use `bb machine provider-cli install <machine> acp-kimi-code`,
`acp-qwen-code`, or `acp-antigravity-acp` to install through the same path.
Antigravity uses the official installer and `agy acp --login`; Kimi and Qwen
use pinned npm packages and the native `kimi login` / `qwen` account flows.
These are separate from local Ollama Qwen
and Pi API connections. A web-chat subscription is not proof of agent access.

The same operations are available through `sdk.plugins.callRpc` on
`provider-acp`: `listSubscriptionAgents` with `{}`,
`configureSubscriptionAgent` with `{id}`, and `startSubscriptionSignIn` with
`{id, hostId}`. Login returns `{terminalId}`. Keep that receipt if the current
surface cannot display the terminal; use BB's terminal list to reopen it.
Repeated calls reuse a running sign-in terminal for that profile and machine;
after it exits, the next call starts a new terminal. No token or password is
returned through RPC or CLI output.

The add command remains compatible: it saves an explicit profile without
replacing an existing custom entry. Existing overrides of these three providers
keep their command, arguments, environment, and working directory; removing an
override restores the built-in provider. Disable it with `bb provider disable
<provider-id>` to hide it from the picker. Models come from the agent's ACP
catalog; presence in the picker does not confirm account authentication.
A changed command, arguments, environment or cwd requires
its own sign-in procedure; the subscription shortcut is disabled for it. Login
credentials remain in the native agent's storage on the chosen machine. No new
credentials are copied between machines. GLM subscription support through ZCode
needs a separately verified adapter; the registry's key-based GLM adapter is
not an account-login substitute.

To hide a detected ACP agent, use `bb provider disable acp-opencode`, or Disable
on Settings → Providers. Restore it with `bb provider enable acp-opencode`.
This leaves other ACP agents and the host CLI intact. Disabled agents skip
background capability probing. `bb provider list --all` includes disabled agents.

Cursor project skills come from `.cursor/skills`, which can link to
`.agents/skills`. BB lists these linked skills as read-only under `cursor-project`.

ACP agents report their own models and may reject unlisted model IDs.
For `acp-opencode` the list mirrors the OpenCode catalog, so add a model to
the OpenCode config rather than bb's `customModels`:

```sh
bb provider models acp-opencode --environment "$BB_ENVIRONMENT_ID"
bb thread spawn --provider acp-opencode --model <provider/model>
```

OpenCode agents are session modes, not models selectable through BB's model
field. OpenCode reports its primary agents as the `mode` session option. BB
asks OpenCode for its models and modes in the directory the thread will run
in: the project's checkout for a new thread, the environment's directory
otherwise. Custom agents from the OpenCode config directory and from the
project's `.opencode/` directory therefore appear in the mode menu:

```sh
bb provider models acp-opencode --project "$BB_PROJECT_ID"
bb thread spawn --provider acp-opencode --option mode=<agent>
```

A new agent file shows up once the stored list is ten minutes old and is read
again. The same holds for a custom agent with `dialect: "opencode"`; every
other ACP agent is asked once per machine.

bb lists only the agents OpenCode itself loads, and OpenCode does not read
agent files from other folders such as `.agents/agents/`. To use such a folder,
set `OPENCODE_CONFIG_DIR` as a machine variable or in a custom agent's `env`; a
relative value is resolved in each workspace, so `.agents` lists every
project's own `.agents/agents/*.md`:

```sh
printf '.agents' | bb machine env set OPENCODE_CONFIG_DIR
```

Every file in that folder must be a valid OpenCode agent file; OpenCode refuses
to start on one it cannot parse, such as `tools` written as a comma-separated
list.

Grok Build advertises models and `thought_level` options over ACP, so the
picker follows the connected agent (including `xhigh` on grok-4.6).

BB launches OpenCode sessions with `OPENCODE_CLIENT=acp` and
`OPENCODE_ENABLE_QUESTION_TOOL=false`, overriding inherited and custom launch
values. Native questions have no ACP interaction handler in BB; agents use the
ask-user-question plugin’s `AskUserQuestion` tool instead. This also applies to
custom agents with `dialect: "opencode"` and does not change OpenCode config files.

BB applies the thread's permission mode to OpenCode. OpenCode 1.x reads it
from `OPENCODE_PERMISSION`, which BB sets and OpenCode merges over the
`permission` keys of its own config. OpenCode 2.x ignores that variable, so BB
writes the same rules (`edit`, `shell`, `webfetch` and `external_directory`, each
on `*`) to the session itself with `opencode api PATCH /api/session/<id>` before
the first prompt, ahead of the session's other rules such as allowed additional
directories. In `accept-edits` OpenCode edits files without asking and asks
before shell commands, web fetches and paths outside the workspace; BB shows
those requests as approvals. In `full` all four are allowed. Changing a thread's
permission mode restarts the OpenCode session with the new policy; the
conversation is restored. In `accept-edits`, if the launch command does not
end in `acp` or OpenCode 2.x rejects the rules, the session fails to start
instead of running without them. In `full` there is nothing to enforce, so a
launch command that does not end in `acp` only logs a warning once.

Approving a request "for session" is remembered by BB for that thread's ACP
session: the agent is answered with its allow-once option, and later requests
with the same subject (the same command, write scope, or tool) are approved
without asking. BB sends an agent's allow-always option only when the agent
offers no allow-once option, so agents such as Cursor do not write the grant to
their global config, and a new thread asks again.

OpenCode and Grok ACP support the core `bb thread compact` command; Cursor ACP
does not expose compatible compaction. Check the actual agent's capabilities
before attempting provider-specific recovery.

OpenCode 2.x also reports compaction through its `opencode/compaction` session metadata. bb maps those notifications to the same compaction row.

bb sends `clientCapabilities.session.compaction: {}` at `initialize`. An agent
that reports its own compaction with the ACP `compaction_update` session update
gets the same "Compacting context" row as Claude Code, Codex, and Pi, and a
`completed` status marks the context compacted. A `failed` or `cancelled`
status shows the compaction as failed, with the agent's `error` text. During
bb's own `/compact`, a `failed` or `cancelled` update also sets the result of
the compaction turn. bb does not show
`compaction_summary_chunk` content. An agent that reports compaction in another
way, such as agent text or a `think` tool call, shows as that text or as a
thought.

Listing models reads only the reasoning choices the agent reports for its
current model; it never switches the agent's model. Selecting an unprobed model
starts a separate discovery session that switches to only that model, with a
five-second timeout, then sets the session's starting model and other changed
options, such as the reasoning level and Fast, back before closing it, including
after a failed or timed-out probe. This matters for agents that save every model
change as their default. Results are cached by model. While
loading, or after failure or an unrecognized response, BB shows no reasoning
selector. Sending never waits for discovery: when a model's catalog entry does
not list the thread's reasoning level, BB leaves reasoning out of the request and
the agent keeps its own setting. CLI and SDK reasoning preferences stay stored.
Failed probes have a 30-second server retry cooldown; a probe the agent answers
without levels is not repeated until the catalog is refreshed. Discovered levels
survive later catalog refreshes. In `bb provider models
<provider-id> --json`, `reasoningDiscovery: "unknown"` means BB has not
discovered the model's levels yet; `"known"` with an empty
`supportedReasoningEfforts` means the model has no selectable levels, not that
it cannot reason. Use `bb provider models <provider-id> --selected-model <model-id>
--json` (SDK: `providers.models({ providerId, selectedModel })`) to request
the same discovery without the picker. Refresh the catalog after changing the
agent's default model. This does not require omp's proposed `_meta.thoughtLevels` extension.

OpenCode Go subscription usage is available in Provider usage when the selected
machine has OpenCode installed and a Go subscription. Sign in to Go in OpenCode
on that machine, then refresh its OpenCode tab. Verify with
`bb settings usage --machine <id-or-name> --json`; the SDK equivalent is
`bb.sdk.system.usageLimits({ hostId, providerId: "acp-opencode" })`.
BB reports Go's five-hour, weekly, and monthly usage and reset times, not local
session token totals or other OpenCode providers' subscriptions.

The collector checks `OPENCODE_API_KEY` first. For an OpenCode 2 database at
`$XDG_DATA_HOME/opencode/opencode.db`, it then reads the `credential` table API
key or official Console OAuth credential that OpenCode selects for each
integration (`opencode-go` before `opencode`). Otherwise it reads the active
official Console account and organization in that database, then
`OPENCODE_AUTH_CONTENT` or `$XDG_DATA_HOME/opencode/auth.json`. OpenCode 2
imports `auth.json` once when it upgrades an OpenCode 1 database and never reads
`auth.json`, `OPENCODE_AUTH_CONTENT`, or the OpenCode 1 Console account, so the
collector reads them only when there is no OpenCode 2 database.
The default data directory is `~/.local/share/opencode`. Database storage is read
only; expired Console sessions must be refreshed by OpenCode. V2 OAuth requires
the device login method and account/organization metadata for the official
Console server. API-key login
prefers the `opencode-go` credential and accepts the shared `opencode` credential
when Go is subscribed. Custom launch `env` values take precedence over the host
environment. A custom OpenCode wrapper must declare
`dialect: "opencode"` and `providerUsage: true` to expose its usage.
Missing credentials, rejected keys, and collection errors remain unavailable
states rather than zero usage. Never print API keys when diagnosing setup.

## Custom ACP agents

Register another ACP agent in the ACP providers plugin's `customAgents`
setting, a JSON array:
`bb plugin config provider-acp set customAgents '[...]'`. Agents from the
official ACP registry are added to the same setting by `bb acp add <agent-id>`.
The plugin re-registers its providers as soon as the setting changes; no
restart is needed.

- Required: `id` (lowercase letters, digits, and dashes; permanent),
  `displayName`, and `command`. The provider id is `acp-<id>`. `cursor` is
  reserved; an entry with id `opencode`, `omp`, `grok`, or `hermes-agent`
  replaces the shipped agent.
- Launch: `args`, `env`, and `cwd`.
- `modelCli` for CLI model listing and selection, `reasoningCli` for
  launch-time reasoning flags, `nativeReasoning` for ACP
  `session/set_config_option` reasoning, and `permissionCli` for
  permission-mode launch flags.
- `dialect` (`cursor`, `opencode`, `omp`, or `grok`) selects the vendor side
  channels bb reads.
- `nativeSkillRoots` adds native skills to the composer: a `user` list resolved
  from the target host's home directory and a `project` list resolved from the
  workspace, each a relative path without dot segments.
- `supportsManualCompaction` (default `false`) shows `/compact` only for agents
  that accept an explicit compaction request.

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
