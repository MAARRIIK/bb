# ACP providers

First-party plugin for ACP (Agent Client Protocol) agent providers: Cursor,
opencode, omp, Grok Build, Hermes Agent, Antigravity, Kimi Code and Qwen Code.
The latter three appear in the normal model picker without adding a profile;
Subscriptions provides their native account sign-in on the chosen machine.

OpenCode Go usage appears under OpenCode in the Provider usage panel for the
selected machine. It reads the official Go endpoint using the machine's OpenCode
Console account or API credentials and reports the five-hour, weekly, and monthly
windows with their reset times. Sign in to Go in OpenCode on that machine.
The same data is available through `bb settings usage --machine <id> --json`
and `bb.sdk.system.usageLimits({ hostId, providerId: "acp-opencode" })`.
Other OpenCode providers and pay-as-you-go spending are not included.

The plugin has no bridge of its own. Every agent it registers runs on the
published ACP kit, `@get-bb/plugin-sdk/provider-bridge/acp`, which its
`bb.host` entry re-exports (`src/host.ts`). That is the whole
point of the kit: a third-party plugin adds an ACP agent exactly the way this
one does, with no bb-side code. The plugin is forkable
(`docs/forkable-plugins.md`): its lint rule and the fork check prove it takes
no shortcut — no file here may import a workspace package.

What lives here:

- `server.ts` — the plugin's runtime: it reconciles one registration per
  agent, from the shipped list (`src/known-agents.ts`) plus whatever the
  `customAgents` setting declares.
- `src/agents.ts` — the agent definition and the setting's schema, built out
  of the kit's own launch-spec schema so what the setting accepts is exactly
  what the bridge parses. The setting itself is a multi-line JSON field
  (`experimental_multiline`) whose description stays at two sentences; the
  field reference — required and optional fields, the replacement rule for a
  shipped agent's id, the `acp-<id>` provider id — is the "Custom ACP Agents"
  chapter of `docs/configuration.md`.
- `src/configured-agents.ts` — resolving the setting's JSON into agent
  definitions, with a warning for each entry it cannot use.
- `src/registry.ts` and `src/registry-service.ts` — the official ACP registry:
  reading its document, turning an `npx` or `uvx` agent into a `customAgents`
  entry, and the `listRegistry` / `addRegistryAgent` / `removeAgent` RPC and
  `bb acp` CLI commands that the settings section (`app.tsx`) and the CLI share.
- `src/declaration.ts` — one agent definition becomes one
  `bb.providers.register` declaration: ids, display names, icons,
  capabilities, and the bridge options it launches with (`acpLaunchSpec`, and
  `acpDialect` for the agents whose vendor side channels the kit reads).
- `src/host.ts` — the `bb.host` artifact, two surfaces in one file: the kit's
  bridge, re-exported, and a host entry whose one RPC asks an agent what it
  supports on the machine it is installed on (`src/contract.ts`,
  `src/probe-capabilities.ts`).
- `icons/` — the provider logos, declared in `package.json` under
  `bb.branding.experimental_icons` so the packaged build ships them.

The kit itself, including the ACP wire schema, the delta translation, the
per-agent dialects and the bridge process, is `packages/provider-bridge-acp`.

## First-run installation and account checks

Antigravity, Kimi Code and Qwen Code participate in the normal first-run agent
setup. Their installed executable is checked independently of Node/npm/npx.
The Install action uses the official Antigravity installer or pinned npm
packages for Qwen Code 0.28.4 and Kimi Code 2.7.3. No installation runs during
an availability or account check.

Account checks use ACP without sending a model prompt. Qwen and Antigravity
open and close an empty session in a temporary directory; Kimi validates its
cached login using the ACP authenticate method. Missing credentials show
Sign in, while protocol errors and timeouts show an unknown state with retry.
Client tool and filesystem requests are refused during the check. Successful
sign-in does not guarantee quota or access to every model.

CLI: inspect with `bb machine provider-cli status <machine> --json`, install
with `bb machine provider-cli install <machine> acp-qwen-code` (or
`acp-kimi-code` / `acp-antigravity-acp`), then use the existing
`bb acp subscriptions login <profile-id> --machine <machine>` flow. SDK clients
use the same provider installation/health methods and subscription RPCs.
Custom launch configurations are preserved and retain their own setup requirements.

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

Build from the repository root on Apple silicon. The Dockerfile checks the
archive against the pinned SHA-512 before extracting the executable.

```sh
set -e
context=$(mktemp -d)
curl -fL https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-arm/cli_linux_arm64.tar.gz -o "$context/agy.tar.gz"
docker --context desktop-linux build --network=none -f plugins/provider-acp/Antigravity.Dockerfile -t bb-agy-local:1.5.29-arm64 "$context"
docker --context desktop-linux build --network=none -t bb-agy-isolated:1.5.29-arm64 plugins/provider-acp/isolated
rm "$context/agy.tar.gz"
rmdir "$context"
```
